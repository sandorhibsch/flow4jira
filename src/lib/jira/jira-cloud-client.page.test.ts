import { JiraCloudClient } from "./jira-cloud-client";
import type { JiraConfig, JiraIssue } from "./jira-types";
import type { JiraPageCursor } from "./board-issue-page-source";
import { createMockJiraIssue } from "@/lib/testutils/create-mocks";

const originalFetch = global.fetch;
const fetchDouble = jest.fn<
  ReturnType<typeof fetch>,
  Parameters<typeof fetch>
>();

const config: JiraConfig = {
  instanceType: "cloud",
  baseUrl: "https://example.atlassian.net",
  basicAuth: { email: "developer@example.com", apiToken: "cloud-token" },
};

function responsePage({
  isLast,
  nextPageToken,
  keys,
}: {
  isLast: boolean;
  nextPageToken?: string | null;
  keys: string[];
}): Response {
  const body: {
    isLast: boolean;
    nextPageToken?: string | null;
    issues: JiraIssue[];
  } = {
    isLast,
    issues: keys.map((key) => createMockJiraIssue({ key })),
  };
  if (nextPageToken !== undefined) body.nextPageToken = nextPageToken;
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  } as Response;
}

describe("JiraCloudClient board page source", () => {
  beforeAll(() => {
    global.fetch = fetchDouble;
  });

  beforeEach(() => {
    fetchDouble.mockReset();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("fetches the first enhanced board page with Cloud auth and query policy", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({
        isLast: false,
        nextPageToken: "page-2",
        keys: ["FLOW-1", "FLOW-2"],
      }),
    );
    const signal = new AbortController().signal;

    const page = await new JiraCloudClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      undefined,
      signal,
    );

    expect(fetchDouble).toHaveBeenCalledWith(
      "https://example.atlassian.net/rest/software/1.0/board/17/issue?jql=type+in+standardIssueTypes%28%29+and+type+not+in+%28Epic%29+and+updated%3E%3D-30d&maxResults=100&fields=summary%2Cissuetype%2Cstatus%2Ccreated%2Cresolutiondate&expand=changelog",
      {
        method: "GET",
        signal,
        headers: {
          Authorization: `Basic ${Buffer.from("developer@example.com:cloud-token").toString("base64")}`,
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
      nextCursor: { kind: "cloud-token", nextPageToken: "page-2" },
    });
    expect(page).not.toHaveProperty("reportedTotal");
  });

  it("passes the current token and returns the next token", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({
        isLast: false,
        nextPageToken: "page/3+next",
        keys: ["FLOW-3"],
      }),
    );

    const page = await new JiraCloudClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      { kind: "cloud-token", nextPageToken: "page/2+current" },
      new AbortController().signal,
    );

    const requestUrl = fetchDouble.mock.calls[0]?.[0] as string;
    expect(requestUrl).toContain("nextPageToken=page%2F2%2Bcurrent");
    expect(requestUrl.match(/nextPageToken=/g)).toHaveLength(1);
    expect(page.nextCursor).toEqual({
      kind: "cloud-token",
      nextPageToken: "page/3+next",
    });
  });

  it("finishes without a cursor when Jira marks the page as last", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({ isLast: true, keys: ["FLOW-4"] }),
    );

    const page = await new JiraCloudClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      { kind: "cloud-token", nextPageToken: "page-4" },
      new AbortController().signal,
    );

    expect(page.issues.map(({ key }) => key)).toEqual(["FLOW-4"]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("accepts an empty final page", async () => {
    fetchDouble.mockResolvedValueOnce(responsePage({ isLast: true, keys: [] }));

    const page = await new JiraCloudClient(config).fetchPage(
      { boardId: "17", periodDays: 30 },
      undefined,
      new AbortController().signal,
    );

    expect(page).toEqual({ issues: [] });
  });

  it.each([undefined, null, ""])(
    "rejects a non-final page without a usable next token: %s",
    async (nextPageToken) => {
      fetchDouble.mockResolvedValueOnce(
        responsePage({ isLast: false, nextPageToken, keys: ["FLOW-1"] }),
      );

      await expect(
        new JiraCloudClient(config).fetchPage(
          { boardId: "17", periodDays: 30 },
          undefined,
          new AbortController().signal,
        ),
      ).rejects.toThrow(
        "Jira Cloud returned a non-final page without a nextPageToken",
      );
    },
  );

  it("rejects a repeated token that cannot advance pagination", async () => {
    fetchDouble.mockResolvedValueOnce(
      responsePage({
        isLast: false,
        nextPageToken: "same-token",
        keys: ["FLOW-2"],
      }),
    );

    await expect(
      new JiraCloudClient(config).fetchPage(
        { boardId: "17", periodDays: 30 },
        { kind: "cloud-token", nextPageToken: "same-token" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Jira Cloud returned a non-advancing nextPageToken");
  });

  it("rejects a cursor for a different Jira pagination protocol", async () => {
    const cursor: JiraPageCursor = { kind: "server-offset", startAt: 100 };

    await expect(
      new JiraCloudClient(config).fetchPage(
        { boardId: "17", periodDays: 30 },
        cursor,
        new AbortController().signal,
      ),
    ).rejects.toThrow("Jira Cloud requires a cloud-token cursor");
    expect(fetchDouble).not.toHaveBeenCalled();
  });
});
