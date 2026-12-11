import type { BoardIssuePageSource } from "@/lib/jira/board-issue-page-source";
import type { BoardConfigInput } from "@/lib/repositories/board-config.types";
import { createLargeJiraBoardFixture } from "@/lib/testutils/create-large-jira-board";
import {
  createBoardConfig,
  createMockJiraIssue,
} from "@/lib/testutils/create-mocks";
import { RefreshServerBoard } from "./refresh-server-board";

const query = { boardId: "42", periodDays: 60 };
const cursor = { kind: "cloud-token", nextPageToken: "second" } as const;
const budget = {
  maxPages: 5,
  maxIssues: 10,
  maxRawBytes: 100_000,
  deadline: new Date("2099-01-01"),
};

function setup() {
  const previous = createBoardConfig();
  previous.metadata.boardId = query.boardId;
  let published = previous;
  const save = jest.fn(async (input: BoardConfigInput) => {
    published = {
      metadata: { ...previous.metadata, periodDays: input.periodDays },
      workflow: input.workflow,
      processedIssues: input.processedIssues,
    };
    return { success: true, data: published } as const;
  });
  const findByBoardId = jest.fn(
    async () => ({ success: true, data: published }) as const,
  );
  const fetchPage = jest.fn<
    ReturnType<BoardIssuePageSource["fetchPage"]>,
    Parameters<BoardIssuePageSource["fetchPage"]>
  >();
  const createPageSource = jest.fn(() => ({ fetchPage }));
  const service = new RefreshServerBoard(
    { findByBoardId, save },
    createPageSource,
  );
  const command = { query, budget, signal: new AbortController().signal };
  return {
    service,
    command,
    previous,
    save,
    findByBoardId,
    fetchPage,
    createPageSource,
  };
}

describe("RefreshServerBoard", () => {
  it("uses the saved workflow and publishes only after all pages succeed", async () => {
    const { service, command, previous, save, fetchPage, findByBoardId } =
      setup();
    fetchPage.mockResolvedValueOnce({
      issues: [createMockJiraIssue({ key: "FLOW-1" })],
      nextCursor: cursor,
    });
    fetchPage.mockImplementationOnce(async () => {
      expect(save).not.toHaveBeenCalled();
      return { issues: [createMockJiraIssue({ key: "FLOW-2" })] };
    });

    expect(await service.execute(command)).toMatchObject({
      success: true,
      data: { boardId: "42", periodDays: 60, issueCount: 2, pageCount: 2 },
    });
    expect(findByBoardId).toHaveBeenCalledWith(query.boardId);
    expect(fetchPage.mock.calls).toEqual([
      [query, undefined, command.signal],
      [query, cursor, command.signal],
    ]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      ...query,
      workflow: previous.workflow,
      processedIssues: [
        { key: "FLOW-1", created: expect.any(Date) },
        { key: "FLOW-2" },
      ],
    });
  });

  it("keeps the previous result on a later page failure and replaces it on retry", async () => {
    const { service, command, previous, save, fetchPage, findByBoardId } =
      setup();
    const first = {
      issues: [createMockJiraIssue({ key: "FLOW-1" })],
      nextCursor: cursor,
    };
    fetchPage
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("network down"));
    expect(await service.execute(command)).toMatchObject({
      success: false,
      kind: "fetch",
    });
    expect(save).not.toHaveBeenCalled();
    expect((await findByBoardId()).data).toBe(previous);

    fetchPage.mockResolvedValueOnce(first).mockResolvedValueOnce({
      issues: [createMockJiraIssue({ key: "FLOW-2" })],
    });
    expect(await service.execute(command)).toMatchObject({ success: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(
      (await findByBoardId()).data.processedIssues?.map(({ key }) => key),
    ).toEqual(["FLOW-1", "FLOW-2"]);
  });

  it("discards staged issues if cancelled during the final fetch", async () => {
    const { service, command, save, fetchPage } = setup();
    const controller = new AbortController();
    fetchPage.mockResolvedValueOnce({
      issues: [createMockJiraIssue()],
      nextCursor: cursor,
    });
    fetchPage.mockImplementationOnce(async () => {
      controller.abort();
      return { issues: [] };
    });
    expect(
      await service.execute({ ...command, signal: controller.signal }),
    ).toMatchObject({ success: false, kind: "cancelled" });
    expect(save).not.toHaveBeenCalled();
  });

  it("reports a save failure as persistence", async () => {
    const { service, command, save, fetchPage } = setup();
    fetchPage.mockResolvedValueOnce({ issues: [] });
    save.mockRejectedValueOnce(new Error("database down"));
    expect(await service.execute(command)).toMatchObject({
      success: false,
      kind: "persistence",
    });
  });

  it("reports processing failure without replacing the saved board", async () => {
    const { service, command, save, fetchPage } = setup();
    fetchPage.mockResolvedValueOnce({
      issues: [createMockJiraIssue({ self: "invalid URL" })],
    });
    expect(await service.execute(command)).toMatchObject({
      success: false,
      kind: "processing",
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("publishes 2,000 issues in one save after 20 pages", async () => {
    const { service, command, save, fetchPage } = setup();
    const issues = createLargeJiraBoardFixture(2_000);
    fetchPage.mockImplementation(async (_query, pageCursor) => {
      expect(save).not.toHaveBeenCalled();
      const startAt =
        pageCursor?.kind === "server-offset" ? pageCursor.startAt : 0;
      const end = startAt + 100;
      return {
        issues: issues.slice(startAt, end),
        ...(end === issues.length
          ? {}
          : {
              nextCursor: { kind: "server-offset", startAt: end },
            }),
      };
    });

    expect(
      await service.execute({
        ...command,
        budget: {
          ...budget,
          maxPages: 20,
          maxIssues: 2_000,
          maxRawBytes: 32 * 1024 * 1024,
        },
      }),
    ).toMatchObject({
      success: true,
      data: { issueCount: 2_000, pageCount: 20 },
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(
      save.mock.calls[0]?.[0].processedIssues?.map(({ key }) => key),
    ).toEqual(issues.map(({ key }) => key));
  });

  it("keeps concurrent refresh batches separate", async () => {
    const { service, command, save, fetchPage } = setup();
    fetchPage.mockImplementation(async ({ periodDays }, pageCursor) => ({
      issues: [
        createMockJiraIssue({
          key: `FLOW-${periodDays}-${pageCursor ? 2 : 1}`,
        }),
      ],
      ...(pageCursor ? {} : { nextCursor: cursor }),
    }));
    await Promise.all([
      service.execute(command),
      service.execute({ ...command, query: { ...query, periodDays: 30 } }),
    ]);
    expect(
      save.mock.calls.map(([input]) =>
        input.processedIssues?.map(({ key }) => key),
      ),
    ).toEqual([
      ["FLOW-60-1", "FLOW-60-2"],
      ["FLOW-30-1", "FLOW-30-2"],
    ]);
  });
});
