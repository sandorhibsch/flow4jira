import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import type { BoardIssuePageSource } from "@/lib/jira/board-issue-page-source";
import type { IBoardConfigRepository } from "@/lib/repositories/board-config.repository";
import {
  FetchProcessedBoardIssues,
  type FetchProcessedBoardIssuesCommand,
  type FetchProcessedBoardIssuesResult,
} from "./fetch-processed-board-issues";

type RefreshCommand = Omit<FetchProcessedBoardIssuesCommand, "workflow">;
type RefreshFailure = Extract<
  FetchProcessedBoardIssuesResult,
  { success: false }
>;

const cancelled = {
  success: false,
  kind: "cancelled",
  error: "Board refresh cancelled",
} as const;

export class RefreshServerBoard {
  constructor(
    private readonly repository: Pick<
      IBoardConfigRepository,
      "findByBoardId" | "save"
    >,
    private readonly createPageSource: () => BoardIssuePageSource,
  ) {}

  async execute(
    command: RefreshCommand,
  ): Promise<
    | {
        success: true;
        data: {
          boardId: string;
          periodDays: number;
          issueCount: number;
          pageCount: number;
        };
      }
    | RefreshFailure
    | { success: false; kind: "not-found"; error: string }
  > {
    const { query, signal } = command;
    if (signal.aborted) return cancelled;

    let board;
    try {
      const loaded = await this.repository.findByBoardId(query.boardId);
      if (!loaded.success)
        return {
          success: false,
          kind: "persistence",
          error: "Failed to load saved board",
        };
      board = loaded.data;
    } catch {
      return {
        success: false,
        kind: "persistence",
        error: "Failed to load saved board",
      };
    }
    if (signal.aborted) return cancelled;
    if (!board)
      return {
        success: false,
        kind: "not-found",
        error: "Saved board not found",
      };

    let pageSource;
    try {
      pageSource = this.createPageSource();
    } catch {
      return {
        success: false,
        kind: "configuration",
        error: "Server Jira configuration is unavailable",
      };
    }

    const processedIssues: ProcessedFlowIssue[] = [];
    const result = await new FetchProcessedBoardIssues(pageSource).execute(
      { ...command, workflow: board.workflow },
      async ({ issues }) => {
        processedIssues.push(...issues);
      },
    );
    if (!result.success) return result;
    if (signal.aborted) return cancelled;

    try {
      const saved = await this.repository.save({
        ...query,
        boardName: board.metadata.boardName,
        boardType: board.metadata.boardType,
        workflow: board.workflow,
        processedIssues,
      });
      if (!saved.success)
        return {
          success: false,
          kind: "persistence",
          error: "Failed to save refreshed board",
        };
    } catch {
      return {
        success: false,
        kind: "persistence",
        error: "Failed to save refreshed board",
      };
    }

    const { issueCount, pageCount } = result.data;
    return { success: true, data: { ...query, issueCount, pageCount } };
  }
}
