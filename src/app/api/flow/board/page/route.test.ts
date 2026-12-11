import { NextRequest } from "next/server";
import {
  FetchProcessedBoardIssues,
  type FetchProcessedBoardIssuesResult,
} from "@/lib/services/fetch-processed-board-issues";
import {
  createMockJiraIssue,
  TEST_WORKFLOW,
} from "@/lib/testutils/create-mocks";
import { POST } from "./route";

const serverConfig = {
  instanceType: "server",
  baseUrl: "https://jira.example.com",
  bearerToken: "test-token",
};
const validBody = {
  boardId: "42",
  periodDays: 30,
  workflow: TEST_WORKFLOW,
  config: serverConfig,
};

function request(body: unknown) {
  return new NextRequest("http://localhost/api/flow/board/page", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/flow/board/page", () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(["server", "cloud"] as const)(
    "returns one compact %s page with its continuation",
    async (provider) => {
      const raw = createMockJiraIssue({ key: "FLOW-1" });
      const server = provider === "server";
      const fetchJira = jest.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          issues: [raw],
          ...(server
            ? { startAt: 20, maxResults: 100, total: 25 }
            : { isLast: false, nextPageToken: "next+/=" }),
        }),
      );
      const response = await POST(
        request({
          ...validBody,
          config: server
            ? serverConfig
            : {
                instanceType: "cloud",
                baseUrl: serverConfig.baseUrl,
                basicAuth: {
                  email: "jira@example.com",
                  apiToken: "test-token",
                },
              },
          cursor: server
            ? { kind: "server-offset", startAt: 20 }
            : { kind: "cloud-token", nextPageToken: "current+/=" },
        }),
      );
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.data).toEqual({
        issues: [
          expect.objectContaining({
            key: "FLOW-1",
            currentStageKey: expect.any(String),
          }),
        ],
        nextCursor: server
          ? { kind: "server-offset", startAt: 21 }
          : { kind: "cloud-token", nextPageToken: "next+/=" },
        ...(server ? { reportedTotal: 25 } : {}),
      });
      expect(result.data.issues[0]).not.toHaveProperty("changelog");
      expect(result.data.issues[0]).not.toHaveProperty("fields");
      expect(fetchJira).toHaveBeenCalledTimes(1);
      const url = new URL(String(fetchJira.mock.calls[0]?.[0]));
      expect(url.searchParams.get(server ? "startAt" : "nextPageToken")).toBe(
        server ? "20" : "current+/=",
      );
    },
  );

  it("returns a continuation page containing a negative cycle time", async () => {
    const raw = createMockJiraIssue({ key: "FLOW-2" });
    const histories = [
      { created: "2026-10-02T08:00:00Z", status: "Done" },
      { created: "2026-10-04T08:00:00Z", status: "In Progress" },
    ].map(({ created, status }, index) => ({
      id: String(index),
      created,
      author: { displayName: "Test", emailAddress: "test@example.com" },
      items: [
        {
          field: "status",
          fieldtype: "jira",
          fieldId: "status",
          from: null,
          fromString: null,
          to: null,
          toString: status,
        },
      ],
    }));
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        issues: [{ ...raw, changelog: { ...raw.changelog, histories } }],
        isLast: true,
      }),
    );

    const response = await POST(
      request({
        ...validBody,
        config: {
          instanceType: "cloud",
          baseUrl: serverConfig.baseUrl,
          basicAuth: { email: "jira@example.com", apiToken: "test-token" },
        },
        cursor: { kind: "cloud-token", nextPageToken: "page-2" },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { issues: [{ key: "FLOW-2", cycleTimeDays: -2 }] },
    });
  });

  it("preserves continuation on an empty Cloud page", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        issues: [],
        isLast: false,
        nextPageToken: "next",
      }),
    );
    const response = await POST(
      request({
        ...validBody,
        config: {
          instanceType: "cloud",
          baseUrl: serverConfig.baseUrl,
          basicAuth: { email: "jira@example.com", apiToken: "test-token" },
        },
      }),
    );
    expect(await response.json()).toEqual({
      success: true,
      data: {
        issues: [],
        nextCursor: { kind: "cloud-token", nextPageToken: "next" },
      },
    });
  });

  it("rejects a Jira page that exceeds the bounded issue count", async () => {
    const issues = Array.from({ length: 101 }, (_, index) =>
      createMockJiraIssue({ key: `FLOW-${index}` }),
    );
    const fetchJira = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        issues,
        startAt: 0,
        maxResults: 100,
        total: 102,
      }),
    );
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ success: false });
    expect(fetchJira).toHaveBeenCalledTimes(1);
  });

  it.each<{
    result: Extract<FetchProcessedBoardIssuesResult, { success: false }>;
    status: number;
    error: string;
    retryAfter?: string;
  }>([
    {
      result: {
        success: false,
        kind: "fetch",
        category: "upstream",
        error: "Upstream error",
        status: 429,
        retryAfter: 15,
      },
      status: 429,
      error: "Jira rate limit exceeded",
      retryAfter: "15",
    },
    {
      result: {
        success: false,
        kind: "fetch",
        category: "upstream",
        error: "Upstream error",
        status: 403,
      },
      status: 403,
      error: "Jira board request failed (403)",
    },
    {
      result: {
        success: false,
        kind: "fetch",
        category: "upstream",
        error: "Upstream error",
        status: 503,
      },
      status: 502,
      error: "Failed to fetch Jira board page",
    },
    {
      result: {
        success: false,
        kind: "budget",
        limit: "deadline",
        error: "Deadline exceeded",
      },
      status: 504,
      error: "Jira board page timed out",
    },
    {
      result: {
        success: false,
        kind: "cancelled",
        error: "Processing cancelled",
      },
      status: 499,
      error: "Processing cancelled",
    },
    {
      result: {
        success: false,
        kind: "processing",
        error: "Issue processing error",
      },
      status: 500,
      error: "Failed to process Jira board page",
    },
  ])(
    "returns $status for $result.kind",
    async ({ result, status, error, retryAfter }) => {
      jest
        .spyOn(FetchProcessedBoardIssues.prototype, "executePage")
        .mockResolvedValue(result);
      const response = await POST(request(validBody));
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ success: false, error });
      expect(response.headers.get("Retry-After")).toBe(retryAfter ?? null);
    },
  );

  it.each([
    ["board ID", { boardId: "a/b" }],
    ["analysis period", { periodDays: 1.5 }],
    ["workflow", { workflow: undefined }],
    ["empty workflow", { workflow: { ...TEST_WORKFLOW, stages: [] } }],
    ["Jira configuration", { config: undefined }],
    ["Jira Server token", { config: { ...serverConfig, bearerToken: "" } }],
    [
      "Jira Cloud credentials",
      { config: { ...serverConfig, instanceType: "cloud" } },
    ],
    [
      "Jira URL protocol",
      { config: { ...serverConfig, baseUrl: "ftp://jira.example.com" } },
    ],
    ["Server offset", { cursor: { kind: "server-offset", startAt: -1 } }],
    [
      "cursor provider",
      { cursor: { kind: "cloud-token", nextPageToken: "page-2" } },
    ],
  ])(
    "returns 400 for an invalid %s before calling Jira",
    async (_field, override) => {
      const fetchJira = jest
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected Jira call"));
      try {
        const response = await POST(request({ ...validBody, ...override }));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ success: false });
        expect(fetchJira).not.toHaveBeenCalled();
      } finally {
        fetchJira.mockRestore();
      }
    },
  );
});
