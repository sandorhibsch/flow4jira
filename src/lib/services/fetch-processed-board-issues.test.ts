import type {
  BoardIssuePageSource,
  JiraIssuePage,
  JiraPageCursor,
} from "@/lib/jira/board-issue-page-source";
import { JiraApiError } from "@/lib/jira/jira-client-base";
import type { JiraIssue } from "@/lib/jira/jira-types";
import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import {
  createMockJiraIssue,
  createMockProcessedIssue,
  TEST_WORKFLOW,
} from "@/lib/testutils/create-mocks";
import {
  FetchProcessedBoardIssues,
  type FetchProcessedBoardIssuesCommand,
  type ProcessedIssueBatch,
} from "./fetch-processed-board-issues";

class PageSourceFake implements BoardIssuePageSource {
  readonly calls: Array<{
    cursor: JiraPageCursor | undefined;
    signal: AbortSignal;
  }> = [];

  constructor(
    private readonly responses: Array<JiraIssuePage | Error>,
    private readonly events: string[] = [],
  ) {}

  async fetchPage(
    _query: FetchProcessedBoardIssuesCommand["query"],
    cursor: JiraPageCursor | undefined,
    signal: AbortSignal,
  ): Promise<JiraIssuePage> {
    this.calls.push({ cursor, signal });
    this.events.push(`fetch:${this.calls.length}`);
    const response = this.responses[this.calls.length - 1];
    if (!response) throw new Error("Unexpected page request");
    if (response instanceof Error) throw response;
    return response;
  }
}

function issue(key: string): JiraIssue {
  return createMockJiraIssue({
    key,
    changelog: {
      self: `https://jira.example.com/rest/api/3/issue/${key}/changelog`,
      maxResults: 0,
      startAt: 0,
      total: 0,
      isLast: true,
      histories: [],
    },
  });
}

function command(
  overrides: Partial<FetchProcessedBoardIssuesCommand> = {},
): FetchProcessedBoardIssuesCommand {
  return {
    query: { boardId: "17", periodDays: 30 },
    workflow: TEST_WORKFLOW,
    budget: {
      maxPages: 10,
      maxIssues: 1_000,
      maxRawBytes: 10_000_000,
      deadline: new Date("2030-01-01T00:00:00.000Z"),
    },
    signal: new AbortController().signal,
    ...overrides,
  };
}

function processor(
  calls: Array<[typeof TEST_WORKFLOW, JiraIssue, JiraIssue["changelog"]]>,
  events: string[] = [],
) {
  return (
    workflow: typeof TEST_WORKFLOW,
    jiraIssue: JiraIssue,
    changelog: JiraIssue["changelog"],
  ): ProcessedFlowIssue => {
    calls.push([workflow, jiraIssue, changelog]);
    events.push(`process:${jiraIssue.key}`);
    return createMockProcessedIssue({ key: jiraIssue.key });
  };
}

describe("FetchProcessedBoardIssues", () => {
  const now = () => new Date("2026-11-21T12:00:00.000Z").getTime();

  it("processes and emits each page before requesting the next page", async () => {
    const events: string[] = [];
    const firstIssues = [issue("FLOW-1"), issue("FLOW-2")];
    const secondIssues = [issue("FLOW-3")];
    const source = new PageSourceFake(
      [
        {
          issues: firstIssues,
          nextCursor: { kind: "server-offset", startAt: 2 },
          reportedTotal: 3,
          estimatedBytes: 200,
        },
        { issues: secondIssues, reportedTotal: 3, estimatedBytes: 100 },
      ],
      events,
    );
    const processCalls: Array<
      [typeof TEST_WORKFLOW, JiraIssue, JiraIssue["changelog"]]
    > = [];
    const batches: ProcessedIssueBatch[] = [];
    const service = new FetchProcessedBoardIssues(
      source,
      processor(processCalls, events),
      now,
    );

    const result = await service.execute(command(), async (batch) => {
      events.push(`emit:${batch.pageNumber}`);
      batches.push(batch);
    });

    expect(result).toEqual({
      success: true,
      data: { pageCount: 2, issueCount: 3, rawBytes: 300 },
    });
    expect(events).toEqual([
      "fetch:1",
      "process:FLOW-1",
      "process:FLOW-2",
      "emit:1",
      "fetch:2",
      "process:FLOW-3",
      "emit:2",
    ]);
    expect(source.calls.map(({ cursor }) => cursor)).toEqual([
      undefined,
      { kind: "server-offset", startAt: 2 },
    ]);
    expect(processCalls).toEqual([
      [TEST_WORKFLOW, firstIssues[0], firstIssues[0]?.changelog],
      [TEST_WORKFLOW, firstIssues[1], firstIssues[1]?.changelog],
      [TEST_WORKFLOW, secondIssues[0], secondIssues[0]?.changelog],
    ]);
    expect(batches.map(({ issues }) => issues.map(({ key }) => key))).toEqual([
      ["FLOW-1", "FLOW-2"],
      ["FLOW-3"],
    ]);
  });

  it("fails on a duplicate issue key without emitting the duplicate page", async () => {
    const source = new PageSourceFake([
      {
        issues: [issue("FLOW-1")],
        nextCursor: { kind: "cloud-token", nextPageToken: "page-2" },
      },
      { issues: [issue("FLOW-1")] },
    ]);
    const batches: ProcessedIssueBatch[] = [];
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(command(), async (batch) => {
      batches.push(batch);
    });

    expect(result).toEqual({
      success: false,
      kind: "fetch",
      category: "pagination",
      error: "Jira returned duplicate issue key FLOW-1",
    });
    expect(batches).toHaveLength(1);
  });

  it("fails on a repeated cursor before processing or emitting that page", async () => {
    const repeatedCursor = {
      kind: "cloud-token" as const,
      nextPageToken: "same",
    };
    const processCalls: Array<
      [typeof TEST_WORKFLOW, JiraIssue, JiraIssue["changelog"]]
    > = [];
    const source = new PageSourceFake([
      { issues: [issue("FLOW-1")], nextCursor: repeatedCursor },
      { issues: [issue("FLOW-2")], nextCursor: repeatedCursor },
    ]);
    const batches: ProcessedIssueBatch[] = [];
    const service = new FetchProcessedBoardIssues(
      source,
      processor(processCalls),
      now,
    );

    const result = await service.execute(command(), async (batch) => {
      batches.push(batch);
    });

    expect(result).toMatchObject({
      success: false,
      kind: "fetch",
      category: "pagination",
    });
    expect(processCalls.map(([, jiraIssue]) => jiraIssue.key)).toEqual([
      "FLOW-1",
    ]);
    expect(batches).toHaveLength(1);
  });

  it("returns safe upstream metadata without exposing the native response", async () => {
    const source = new PageSourceFake([
      new JiraApiError("Rate limited by Jira", 429, new Response("secret"), 30),
    ]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(command(), jest.fn());

    expect(result).toEqual({
      success: false,
      kind: "fetch",
      category: "upstream",
      error: "Rate limited by Jira",
      status: 429,
      retryAfter: 30,
    });
    expect(result).not.toHaveProperty("response");
  });

  it("normalizes unknown provider exceptions and stops fetching", async () => {
    const source = new PageSourceFake([new Error("credentials=secret")]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(command(), jest.fn());

    expect(result).toEqual({
      success: false,
      kind: "fetch",
      category: "upstream",
      error: "Failed to fetch Jira issues",
    });
    expect(source.calls).toHaveLength(1);
  });

  it("does not emit or fetch another page after processing fails", async () => {
    const source = new PageSourceFake([
      {
        issues: [issue("FLOW-1")],
        nextCursor: { kind: "server-offset", startAt: 1 },
      },
      { issues: [issue("FLOW-2")] },
    ]);
    const service = new FetchProcessedBoardIssues(
      source,
      () => {
        throw new Error("bad history");
      },
      now,
    );
    const emit = jest.fn();

    const result = await service.execute(command(), emit);

    expect(result).toEqual({
      success: false,
      kind: "processing",
      error: "Failed to process Jira issue FLOW-1",
    });
    expect(emit).not.toHaveBeenCalled();
    expect(source.calls).toHaveLength(1);
  });

  it("stops after a batch sink failure and reports the persistence phase", async () => {
    const source = new PageSourceFake([
      {
        issues: [issue("FLOW-1")],
        nextCursor: { kind: "server-offset", startAt: 1 },
      },
      { issues: [issue("FLOW-2")] },
    ]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(command(), async () => {
      throw new Error("database secret");
    });

    expect(result).toEqual({
      success: false,
      kind: "persistence",
      error: "Failed to emit processed Jira issue batch",
    });
    expect(source.calls).toHaveLength(1);
  });

  it("returns cancellation before fetching when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const source = new PageSourceFake([{ issues: [issue("FLOW-1")] }]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(
      command({ signal: controller.signal }),
      jest.fn(),
    );

    expect(result).toEqual({
      success: false,
      kind: "cancelled",
      error: "Jira issue processing was cancelled",
    });
    expect(source.calls).toHaveLength(0);
  });

  it("does not process a page when cancellation happens during fetch", async () => {
    const controller = new AbortController();
    const source: BoardIssuePageSource = {
      fetchPage: async () => {
        controller.abort();
        return { issues: [issue("FLOW-1")] };
      },
    };
    const processIssue = jest.fn();
    const service = new FetchProcessedBoardIssues(source, processIssue, now);

    const result = await service.execute(
      command({ signal: controller.signal }),
      jest.fn(),
    );

    expect(result).toMatchObject({ success: false, kind: "cancelled" });
    expect(processIssue).not.toHaveBeenCalled();
  });

  it("does not report success when cancellation happens while emitting", async () => {
    const controller = new AbortController();
    const source = new PageSourceFake([{ issues: [issue("FLOW-1")] }]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(
      command({ signal: controller.signal }),
      async () => {
        controller.abort();
      },
    );

    expect(result).toEqual({
      success: false,
      kind: "cancelled",
      error: "Jira issue processing was cancelled",
    });
  });

  it.each([
    [
      "pages",
      { maxPages: 1 },
      [
        {
          issues: [issue("FLOW-1")],
          nextCursor: { kind: "server-offset" as const, startAt: 1 },
        },
        { issues: [issue("FLOW-2")] },
      ],
      1,
    ],
    [
      "issues",
      { maxIssues: 1 },
      [{ issues: [issue("FLOW-1"), issue("FLOW-2")] }],
      0,
    ],
    [
      "rawBytes",
      { maxRawBytes: 99 },
      [{ issues: [issue("FLOW-1")], estimatedBytes: 100 }],
      0,
    ],
  ])(
    "enforces the %s budget before requesting or emitting excess work",
    async (limit, budgetOverride, pages, expectedBatches) => {
      const source = new PageSourceFake(pages);
      const batches: ProcessedIssueBatch[] = [];
      const base = command();
      const service = new FetchProcessedBoardIssues(source, processor([]), now);

      const result = await service.execute(
        command({ budget: { ...base.budget, ...budgetOverride } }),
        async (batch) => {
          batches.push(batch);
        },
      );

      expect(result).toMatchObject({ success: false, kind: "budget", limit });
      expect(batches).toHaveLength(expectedBatches);
    },
  );

  it("enforces the deadline without relying on timers", async () => {
    const source = new PageSourceFake([{ issues: [issue("FLOW-1")] }]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(
      command({
        budget: {
          ...command().budget,
          deadline: new Date("2026-11-21T11:59:59.000Z"),
        },
      }),
      jest.fn(),
    );

    expect(result).toMatchObject({
      success: false,
      kind: "budget",
      limit: "deadline",
    });
    expect(source.calls).toHaveLength(0);
  });

  it("rejects invalid configuration without fetching", async () => {
    const source = new PageSourceFake([{ issues: [] }]);
    const service = new FetchProcessedBoardIssues(source, processor([]), now);

    const result = await service.execute(
      command({ query: { boardId: "", periodDays: 30 } }),
      jest.fn(),
    );

    expect(result).toMatchObject({ success: false, kind: "configuration" });
    expect(source.calls).toHaveLength(0);
  });
});
