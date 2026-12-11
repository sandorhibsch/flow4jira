import { NextRequest } from "next/server";
import { JiraClientFactory } from "@/lib/jira/jira-client-factory";
import { BoardConfigPgRepository } from "@/lib/repositories/board-config.pg.repository";
import {
  createBoardConfig,
  createMockJiraIssue,
} from "@/lib/testutils/create-mocks";
import { POST } from "./route";

jest.mock("@/lib/repositories/board-config.pg.repository", () => ({
  BoardConfigPgRepository: jest
    .fn()
    .mockImplementation(() => ({ findByBoardId, save })),
}));

const findByBoardId = jest.fn();
const save = jest.fn();
const credentials = {
  instanceType: "server",
  baseUrl: "https://jira.example.com",
  bearerToken: "server-token",
} as const;
const body = { boardId: "42", periodDays: 60 };

function request(input: unknown = body) {
  return new NextRequest("http://localhost/api/board-config/refresh", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

describe("POST /api/board-config/refresh", () => {
  beforeEach(() => {
    jest.replaceProperty(process, "env", {
      ...process.env,
      NEXT_PUBLIC_PERSISTENCE_MODE: "server",
    });
    const board = createBoardConfig();
    findByBoardId.mockResolvedValue({ success: true, data: board });
    save.mockResolvedValue({ success: true, data: board });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it("uses configured Jira credentials and returns only refresh metadata", async () => {
    const config = jest
      .spyOn(JiraClientFactory, "createConfigFromEnv")
      .mockReturnValue(credentials);
    const fetchJira = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({
          issues: [createMockJiraIssue()],
          startAt: 0,
          maxResults: 100,
          total: 1,
        }),
      );
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { ...body, issueCount: 1, pageCount: 1 },
    });
    expect(config).toHaveBeenCalledTimes(1);
    expect(fetchJira.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer server-token",
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(BoardConfigPgRepository).toHaveBeenCalled();
  });

  it.each([
    { ...body, config: credentials },
    { ...body, processedIssues: [] },
    { ...body, workflow: {} },
    { ...body, periodDays: 1.5 },
  ])("rejects invalid input before reading the board", async (input) => {
    expect((await POST(request(input))).status).toBe(400);
    expect(findByBoardId).not.toHaveBeenCalled();
  });

  it("only exposes server-owned refresh in server-persistence mode", async () => {
    process.env.NEXT_PUBLIC_PERSISTENCE_MODE = "local";
    expect((await POST(request())).status).toBe(404);
    expect(findByBoardId).not.toHaveBeenCalled();
  });

  it("distinguishes a missing saved board from repository failure", async () => {
    findByBoardId.mockResolvedValueOnce({ success: true, data: null });
    const missing = await POST(request());
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ kind: "not-found" });

    findByBoardId.mockResolvedValueOnce({
      success: false,
      error: "internal database details",
    });
    const failed = await POST(request());
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({
      success: false,
      kind: "persistence",
      error: "Failed to load saved board",
    });
  });
});
