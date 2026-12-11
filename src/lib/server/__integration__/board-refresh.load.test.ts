import { randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import {
  GET as loadBoard,
  POST as saveBoard,
  DELETE as deleteBoard,
} from "@/app/api/board-config/route";
import { POST as refreshBoard } from "@/app/api/board-config/refresh/route";
import { POST as processPage } from "@/app/api/flow/board/page/route";
import { toProcessedFlowIssueDto } from "@/lib/api/processed-flow-issue.dto";
import { createProcessedBoardIssueLoader } from "@/lib/api/processed-board-page-provider";
import { ServerBoardMetricsService } from "@/lib/browser/server-board-metrics-service";
import { processJiraIssue } from "@/lib/flow/processor";
import { BOARD_QUERY_POLICY } from "@/lib/jira/jira-board-query-policy";
import type { JiraConfig, JiraInstanceType } from "@/lib/jira/jira-types";
import { calculateSummary } from "@/lib/metrics/metrics-calculator";
import { BoardConfigLocalRepository } from "@/lib/repositories/board-config.local.repository";
import { BoardConfigClientServer } from "@/lib/repositories/client/boardconfig-client-server";
import prisma from "@/lib/server/db/prisma-client";
import { BoardMetricsService } from "@/lib/services/board-metrics-service";
import { createLargeJiraBoardFixture } from "@/lib/testutils/create-large-jira-board";
import { TEST_WORKFLOW } from "@/lib/testutils/create-mocks";
import { fakeBoardJiraPage } from "@/lib/testutils/fake-board-jira";
import { listenOnLoopback } from "@/lib/testutils/loopback-http";

type Sample = {
  method: string;
  path: string;
  requestBytes: number;
  responseBytes: number;
};
type HttpServer = Awaited<ReturnType<typeof listenOnLoopback>>;

async function record(samples: Sample[], request: Request, response: Response) {
  samples.push({
    method: request.method,
    path: new URL(request.url).pathname,
    requestBytes:
      request.method === "GET"
        ? 0
        : (await request.clone().arrayBuffer()).byteLength,
    responseBytes: (await response.clone().arrayBuffer()).byteLength,
  });
  return response;
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    key: (index) => [...values.keys()][index] ?? null,
    clear: () => values.clear(),
  };
}

const matrix = (["local", "server"] as const).flatMap((mode) =>
  (["cloud", "server"] as const).flatMap((jira) =>
    [100, 1_000, 2_000].map((issueCount) => ({ mode, jira, issueCount })),
  ),
);

beforeAll(() => {
  const url = new URL(process.env.DATABASE_URL ?? "http://unset");
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/flow4jira_test" ||
    url.search
  ) {
    throw new Error(
      "Point DATABASE_URL at a dedicated loopback flow4jira_test database",
    );
  }
});

afterAll(async () => prisma.$disconnect());

it.each(matrix)(
  "$mode persistence with $jira Jira and $issueCount issues",
  async ({ mode, jira, issueCount }) => {
    const boardId = String(randomInt(1_000_000_000, 2_000_000_000));
    const input = { boardId, periodDays: 30, workflow: TEST_WORKFLOW };
    const issues = createLargeJiraBoardFixture(issueCount);
    const jiraTraffic: Sample[] = [];
    const appTraffic: Sample[] = [];
    const jiraServer = await listenOnLoopback((request) =>
      record(
        jiraTraffic,
        request,
        fakeBoardJiraPage(new URL(request.url), issues),
      ),
    );
    let app: HttpServer | undefined;
    let removeSeed: (() => Promise<unknown>) | undefined;
    const clock = jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.UTC(2026, 10, 16, 12));
    const env = jest.replaceProperty(process, "env", {
      ...process.env,
      NEXT_PUBLIC_PERSISTENCE_MODE: mode,
      JIRA_INSTANCE_TYPE: jira satisfies JiraInstanceType,
      JIRA_BASE_URL: jiraServer.origin,
      JIRA_PERSONAL_ACCESS_TOKEN: "fixture-token",
      JIRA_EMAIL: "fixture@example.com",
      JIRA_API_TOKEN: "fixture-token",
    });
    try {
      app = await listenOnLoopback(async (request) => {
        const path = new URL(request.url).pathname;
        const next = new NextRequest(request.clone());
        if (path === "/api/flow/board/page" && request.method === "POST") {
          return record(appTraffic, request, await processPage(next));
        }
        if (path === "/api/board-config/refresh" && request.method === "POST") {
          return record(appTraffic, request, await refreshBoard(next));
        }
        if (path === "/api/board-config") {
          if (request.method === "GET")
            return record(appTraffic, request, await loadBoard(next));
          if (request.method === "POST")
            return record(appTraffic, request, await saveBoard(next));
          if (request.method === "DELETE") return deleteBoard(next);
        }
        return new Response(null, { status: 404 });
      });
      const origin = app.origin;
      const fetchApp: typeof fetch = (path, init) =>
        fetch(new URL(String(path), origin), init);
      const serverRepository = new BoardConfigClientServer(fetchApp);
      const storage = memoryStorage();
      const localRepository = new BoardConfigLocalRepository(storage);
      const databaseMode = mode === "server";
      const repository = databaseMode ? serverRepository : localRepository;
      const seeded = await repository.save(input);
      if (!seeded.success) throw new Error(`Seed failed: ${seeded.error}`);
      if (databaseMode) {
        removeSeed = async () => {
          const removed = await serverRepository.delete(boardId);
          if (!removed.success || !removed.data)
            throw new Error("Failed to remove the load-test board");
        };
      }
      appTraffic.length = 0;

      const config: JiraConfig =
        jira === "cloud"
          ? {
              instanceType: jira,
              baseUrl: jiraServer.origin,
              basicAuth: {
                email: "fixture@example.com",
                apiToken: "fixture-token",
              },
            }
          : {
              instanceType: jira,
              baseUrl: jiraServer.origin,
              bearerToken: "fixture-token",
            };
      const service = databaseMode
        ? new ServerBoardMetricsService(serverRepository, fetchApp)
        : new BoardMetricsService(
            localRepository,
            createProcessedBoardIssueLoader(() => config, fetchApp),
          );

      const started = performance.now();
      const refreshed = await service.refresh(seeded.data, input.periodDays);
      const durationMs = Math.round(performance.now() - started);
      if (!refreshed.success)
        throw new Error(
          `Refresh failed: ${refreshed.kind} - ${refreshed.error}`,
        );
      const actual = refreshed.data.processedIssues ?? [];
      const baseline = issues.map((issue) =>
        processJiraIssue(TEST_WORKFLOW, issue, issue.changelog),
      );
      expect(actual.map(toProcessedFlowIssueDto)).toEqual(
        baseline.map(toProcessedFlowIssueDto),
      );
      expect(calculateSummary(actual)).toEqual(calculateSummary(baseline));

      const pages = Math.ceil(issueCount / BOARD_QUERY_POLICY.pageSize);
      expect(jiraTraffic).toHaveLength(pages);
      if (databaseMode) {
        expect(appTraffic.map(({ method, path }) => [method, path])).toEqual([
          ["POST", "/api/board-config/refresh"],
          ["GET", "/api/board-config"],
        ]);
        expect(appTraffic[0]?.requestBytes).toBe(
          Buffer.byteLength(JSON.stringify({ boardId, periodDays: 30 })),
        );
        expect(appTraffic[0]?.responseBytes).toBeLessThan(512);
      } else {
        expect(appTraffic.map(({ method, path }) => [method, path])).toEqual(
          Array.from({ length: pages }, () => ["POST", "/api/flow/board/page"]),
        );
        expect(
          Math.max(...appTraffic.map(({ responseBytes }) => responseBytes)),
        ).toBeLessThan(100_000);
        const saved = await localRepository.findByBoardId(boardId);
        expect(
          saved.success && saved.data?.processedIssues?.map(({ key }) => key),
        ).toEqual(issues.map(({ key }) => key));
      }
      console.info(
        JSON.stringify({
          mode,
          jira,
          issueCount,
          durationMs,
          jiraRequests: jiraTraffic.length,
          jiraResponseBytes: jiraTraffic.reduce(
            (sum, sample) => sum + sample.responseBytes,
            0,
          ),
          appRequestBytes: appTraffic.reduce(
            (sum, sample) => sum + sample.requestBytes,
            0,
          ),
          appResponseBytes: appTraffic.reduce(
            (sum, sample) => sum + sample.responseBytes,
            0,
          ),
          maxAppResponseBytes: Math.max(
            ...appTraffic.map(({ responseBytes }) => responseBytes),
          ),
          ...(databaseMode
            ? {
                refreshResponseBytes: appTraffic[0]?.responseBytes,
                reloadResponseBytes: appTraffic[1]?.responseBytes,
              }
            : {
                localSavedBytes: Buffer.byteLength(
                  storage.getItem(storage.key(0) ?? "") ?? "",
                ),
              }),
        }),
      );
    } finally {
      clock.mockRestore();
      env.restore();
      try {
        await removeSeed?.();
      } finally {
        await Promise.all([app?.close(), jiraServer.close()]);
      }
    }
  },
  30_000,
);
