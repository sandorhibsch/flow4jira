import { JiraServerClient } from "./jira-server-client";
import type { JiraConfig, JiraIssue } from "./jira-types";
import type { JiraPageCursor } from "./board-issue-page-source";
import { createMockJiraIssue } from "@/lib/testutils/create-mocks";

const originalFetch = global.fetch;
const fetchDouble = jest.fn<
  ReturnType<typeof fetch>,
  Parameters<typeof fetch>
>();

const config: JiraConfig = {
  instanceType: "server",
  baseUrl: "https://jira.example.com",
  bearerToken: "server-token",
};

function responsePage({
  startAt,
  maxResults,
  total,
  keys,
}: {
  startAt: number;
  maxResults: number;
  total?: number;
  keys: string[];
}): Response {
  const body: {
    startAt: number;
    maxResults: number;
    total?: number;
    issues: JiraIssue[];
  } = {
    startAt,
    maxResults,
    issues: keys.map((key) => createMockJiraIssue({ key })),
  };
  if (total !== undefined) body.total = total;
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  } as Response;
}

describe("JiraServerClient board page source", () => {
  beforeAll(() => {
    global.fetch = fetchDouble;
  });

  beforeEach(() => {
    fetchDouble.mockReset();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("fetches the first board page with Server auth and adapter-owned query policy", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({
        startAt: 0,
        maxResults: 100,
        total: 3,
        keys: ["FLOW-1", "FLOW-2"],
      }),
    );
    const signal = new AbortController().signal;

    const page = await new JiraServerClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      undefined,
      signal,
    );

    expect(fetchDouble).toHaveBeenCalledWith(
      "https://jira.example.com/rest/agile/latest/board/17/issue?jql=type+in+standardIssueTypes%28%29+and+type+not+in+%28Epic%29+and+updated%3E%3D-30d&maxResults=100&fields=summary%2Cissuetype%2Cstatus%2Ccreated%2Cresolutiondate&expand=changelog&startAt=0",
      {
        method: "GET",
        signal,
        headers: {
          Authorization: "Bearer server-token",
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      },
    );
    expect(page).toEqual({
      issues: [
        expect.objectContaining({ key: "FLOW-1" }),
        expect.objectContaining({ key: "FLOW-2" }),
      ],
      nextCursor: { kind: "server-offset", startAt: 2 },
      reportedTotal: 3,
    });
  });

  it("advances by the actual issue count and finishes at the reported total", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({ startAt: 2, maxResults: 100, total: 3, keys: ["FLOW-3"] }),
    );

    const page = await new JiraServerClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      { kind: "server-offset", startAt: 2 },
      new AbortController().signal,
    );

    expect(fetchDouble.mock.calls[0]?.[0] as string).toContain("startAt=2");
    expect(page.nextCursor).toBeUndefined();
    expect(page.issues.map(({ key }) => key)).toEqual(["FLOW-3"]);
  });

  it("uses the returned page size when total is absent", async () => {
    fetchDouble
      .mockResolvedValueOnce(
        responsePage({ startAt: 0, maxResults: 2, keys: ["FLOW-1", "FLOW-2"] }),
      )
      .mockResolvedValueOnce(
        responsePage({ startAt: 2, maxResults: 2, keys: ["FLOW-3"] }),
      );
    const client = new JiraServerClient(config);
    const signal = new AbortController().signal;

    const first = await client.fetchPage(
      { boardId: "17", periodDays: 30 },
      undefined,
      signal,
    );
    const second = await client.fetchPage(
      { boardId: "17", periodDays: 30 },
      first.nextCursor,
      signal,
    );

    expect(first.nextCursor).toEqual({ kind: "server-offset", startAt: 2 });
    expect(first).not.toHaveProperty("reportedTotal");
    expect(second.nextCursor).toBeUndefined();
  });

  it("stops safely on an empty page even when Jira reports more issues", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({ startAt: 2, maxResults: 2, total: 10, keys: [] }),
    );

    const page = await new JiraServerClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      { kind: "server-offset", startAt: 2 },
      new AbortController().signal,
    );

    expect(page.nextCursor).toBeUndefined();
  });

  it("rejects a cursor for a different Jira pagination protocol", async () => {
    const cursor: JiraPageCursor = {
      kind: "cloud-token",
      nextPageToken: "next",
    };

    await expect(
      new JiraServerClient(config).fetchPage(
        { boardId: "17", periodDays: 30 },
        cursor,
        new AbortController().signal,
      ),
    ).rejects.toThrow("Jira Server requires a server-offset cursor");
    expect(fetchDouble).not.toHaveBeenCalled();
  });

  it("rejects response metadata that would not advance the requested offset", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({
        startAt: 0,
        maxResults: 2,
        total: 10,
        keys: ["FLOW-1", "FLOW-2"],
      }),
    );

    await expect(
      new JiraServerClient(config).fetchPage(
        { boardId: "17", periodDays: 30 },
        { kind: "server-offset", startAt: 2 },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Jira Server returned startAt 0 for requested offset 2");
  });

  it("does not send an already-aborted page request", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    await expect(
      new JiraServerClient(config).fetchPage(
        { boardId: "17", periodDays: 30 },
        undefined,
        controller.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(fetchDouble).not.toHaveBeenCalled();
  });
});
