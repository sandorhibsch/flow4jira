import { NextRequest } from "next/server";
import { JiraClientFactory } from "@/lib/jira/jira-client-factory";
import { mockJiraIssue } from "@/lib/testutils/create-mocks";
import { GET } from "./route";

function request(params: Record<string, string> = {}) {
  return new NextRequest(
    `http://localhost/api/flow/issues?${new URLSearchParams(params)}`,
  );
}

describe("GET /api/flow/issues", () => {
  const config = {
    baseUrl: "https://jira.example.com",
    instanceType: "server",
    bearerToken: "test-token",
  } as const;

  afterEach(() => jest.restoreAllMocks());

  it("returns one Server page and advances by the actual issue count", async () => {
    jest
      .spyOn(JiraClientFactory, "createConfigFromEnv")
      .mockReturnValue(config);
    const fetchJira = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({
          issues: [mockJiraIssue],
          startAt: 5,
          maxResults: 50,
          total: 10,
        }),
      );

    const response = await GET(
      request({ jql: "project = FLOW", startAt: "5" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        issues: [mockJiraIssue],
        nextCursor: { kind: "server-offset", startAt: 6 },
        reportedTotal: 10,
      },
    });
    expect(fetchJira).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchJira.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/rest/api/latest/search");
    expect(url.searchParams.get("jql")).toBe("project = FLOW");
    expect(url.searchParams.get("startAt")).toBe("5");
  });

  it("passes Cloud tokens through unchanged without an offset", async () => {
    jest.spyOn(JiraClientFactory, "createConfigFromEnv").mockReturnValue({
      instanceType: "cloud",
      baseUrl: config.baseUrl,
      basicAuth: { email: "jira@example.com", apiToken: "test-token" },
    });
    const fetchJira = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          issues: [mockJiraIssue],
          isLast: false,
          nextPageToken: "next+/=",
        }),
      )
      .mockResolvedValueOnce(Response.json({ issues: [], isLast: true }));

    const first = await GET(request());
    expect(await first.json()).toMatchObject({
      success: true,
      data: { nextCursor: { kind: "cloud-token", nextPageToken: "next+/=" } },
    });
    expect(fetchJira).toHaveBeenCalledTimes(1);
    const second = await GET(request({ nextPageToken: "next+/=" }));
    expect(await second.json()).toMatchObject({
      success: true,
      data: { issues: [] },
    });
    expect(fetchJira).toHaveBeenCalledTimes(2);
    const urls = fetchJira.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map((url) => url.pathname)).toEqual([
      "/rest/api/3/search/jql",
      "/rest/api/3/search/jql",
    ]);
    expect(urls.map((url) => url.searchParams.get("startAt"))).toEqual([
      null,
      null,
    ]);
    expect(urls.map((url) => url.searchParams.get("nextPageToken"))).toEqual([
      null,
      "next+/=",
    ]);
    expect(urls[0]?.searchParams.get("jql")).toBe("updated>=-1d");
  });

  it.each<Record<string, string>>([
    { startAt: "-1" },
    { startAt: "2", nextPageToken: "token" },
    { nextPageToken: "token" },
  ])(
    "rejects an invalid Server cursor %j without calling Jira",
    async (params) => {
      jest
        .spyOn(JiraClientFactory, "createConfigFromEnv")
        .mockReturnValue(config);
      const fetchJira = jest
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected request"));
      expect((await GET(request(params))).status).toBe(400);
      expect(fetchJira).not.toHaveBeenCalled();
    },
  );
});
