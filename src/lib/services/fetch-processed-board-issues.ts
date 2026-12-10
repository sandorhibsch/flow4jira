import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import { processJiraIssue } from "@/lib/flow/processor";
import type {
  BoardIssuePageSource,
  BoardIssueQuery,
  JiraPageCursor,
} from "@/lib/jira/board-issue-page-source";
import { JiraApiError } from "@/lib/jira/jira-client-base";
import type { JiraIssue } from "@/lib/jira/jira-types";
import type { WorkflowDefinition } from "@/lib/jira/workflow-config";

export interface RefreshBudget {
  maxPages: number;
  maxIssues: number;
  maxRawBytes: number;
  deadline: Date;
}

export interface FetchProcessedBoardIssuesCommand {
  query: BoardIssueQuery;
  workflow: WorkflowDefinition;
  budget: RefreshBudget;
  signal: AbortSignal;
}

export interface ProcessedIssueBatch {
  issues: ProcessedFlowIssue[];
  pageNumber: number;
  processedCount: number;
  reportedTotal?: number;
  nextCursor?: JiraPageCursor;
}

export type FetchProcessedBoardIssuesResult =
  | {
      success: true;
      data: {
        pageCount: number;
        issueCount: number;
        rawBytes: number;
        nextCursor?: JiraPageCursor;
        reportedTotal?: number;
      };
    }
  | { success: false; kind: "configuration"; error: string }
  | {
      success: false;
      kind: "fetch";
      category: "upstream" | "pagination";
      error: string;
      status?: number;
      retryAfter?: number;
    }
  | { success: false; kind: "processing"; error: string }
  | { success: false; kind: "persistence"; error: string }
  | {
      success: false;
      kind: "budget";
      limit: "pages" | "issues" | "rawBytes" | "deadline";
      error: string;
    }
  | { success: false; kind: "cancelled"; error: string };

type IssueProcessor = (
  workflow: WorkflowDefinition,
  issue: JiraIssue,
  changelog: JiraIssue["changelog"],
) => ProcessedFlowIssue;

type BatchSink = (batch: ProcessedIssueBatch) => Promise<void>;

const CANCELLED: FetchProcessedBoardIssuesResult = {
  success: false,
  kind: "cancelled",
  error: "Jira issue processing was cancelled",
};

/**
 * Coordinates a bounded board read without retaining raw Jira pages.
 *
 * Provider-specific pagination stays in the page source. The supplied sink is
 * called after each page has been transformed and before the next page is
 * requested.
 */
export class FetchProcessedBoardIssues {
  constructor(
    private readonly pageSource: BoardIssuePageSource,
    private readonly processIssue: IssueProcessor = processJiraIssue,
    private readonly now: () => number = Date.now,
  ) {}

  execute(
    command: FetchProcessedBoardIssuesCommand,
    emitBatch: BatchSink,
  ): Promise<FetchProcessedBoardIssuesResult> {
    return this.run(command, emitBatch);
  }

  executePage(
    command: FetchProcessedBoardIssuesCommand,
    cursor: JiraPageCursor | undefined,
    emitBatch: BatchSink,
  ): Promise<FetchProcessedBoardIssuesResult> {
    return this.run(command, emitBatch, { cursor });
  }

  private async run(
    command: FetchProcessedBoardIssuesCommand,
    emitBatch: BatchSink,
    singlePage?: { cursor: JiraPageCursor | undefined },
  ): Promise<FetchProcessedBoardIssuesResult> {
    const configurationError = validateCommand(command);
    if (configurationError) return configurationError;

    const { budget, query, signal, workflow } = command;
    const refreshStopReason = () => {
      if (signal.aborted) return CANCELLED;
      if (this.now() >= budget.deadline.getTime()) {
        return budgetFailure("deadline");
      }
      return undefined;
    };
    const issueKeys = new Set<string>();
    const cursors = new Set<string>();
    let cursor = singlePage?.cursor;
    if (cursor) cursors.add(serializeCursor(cursor));
    let pageCount = 0;
    let issueCount = 0;
    let rawBytes = 0;

    while (true) {
      const stoppedBeforeFetch = refreshStopReason();
      if (stoppedBeforeFetch) return stoppedBeforeFetch;
      if (pageCount >= budget.maxPages) return budgetFailure("pages");

      let page;
      try {
        page = await this.pageSource.fetchPage(query, cursor, signal);
      } catch (error) {
        if (signal.aborted) return CANCELLED;
        if (error instanceof JiraApiError) {
          return {
            success: false,
            kind: "fetch",
            category: "upstream",
            error: error.message,
            status: error.status,
            ...(error.retryAfter === undefined
              ? {}
              : { retryAfter: error.retryAfter }),
          };
        }
        return {
          success: false,
          kind: "fetch",
          category: "upstream",
          error: "Failed to fetch Jira issues",
        };
      }

      pageCount += 1;
      const stoppedAfterFetch = refreshStopReason();
      if (stoppedAfterFetch) return stoppedAfterFetch;

      const pageBytes =
        page.estimatedBytes ??
        new TextEncoder().encode(JSON.stringify(page.issues)).byteLength;
      if (rawBytes + pageBytes > budget.maxRawBytes) {
        return budgetFailure("rawBytes");
      }
      if (issueCount + page.issues.length > budget.maxIssues) {
        return budgetFailure("issues");
      }

      if (page.nextCursor) {
        const cursorKey = serializeCursor(page.nextCursor);
        if (cursors.has(cursorKey)) {
          return paginationFailure("Jira returned a repeated page cursor");
        }
        cursors.add(cursorKey);
      }

      const pageIssueKeys = new Set<string>();
      for (const issue of page.issues) {
        if (issueKeys.has(issue.key) || pageIssueKeys.has(issue.key)) {
          return paginationFailure(
            `Jira returned duplicate issue key ${issue.key}`,
          );
        }
        pageIssueKeys.add(issue.key);
      }

      const processedIssues: ProcessedFlowIssue[] = [];
      for (const issue of page.issues) {
        const stoppedBeforeIssue = refreshStopReason();
        if (stoppedBeforeIssue) return stoppedBeforeIssue;
        try {
          processedIssues.push(
            this.processIssue(workflow, issue, issue.changelog),
          );
        } catch {
          return {
            success: false,
            kind: "processing",
            error: `Failed to process Jira issue ${issue.key}`,
          };
        }
      }

      const stoppedBeforeEmit = refreshStopReason();
      if (stoppedBeforeEmit) return stoppedBeforeEmit;

      const nextIssueCount = issueCount + processedIssues.length;
      if (processedIssues.length > 0) {
        try {
          await emitBatch({
            issues: processedIssues,
            pageNumber: pageCount,
            processedCount: nextIssueCount,
            ...(page.reportedTotal === undefined
              ? {}
              : { reportedTotal: page.reportedTotal }),
            ...(page.nextCursor === undefined
              ? {}
              : { nextCursor: page.nextCursor }),
          });
        } catch {
          if (signal.aborted) return CANCELLED;
          return {
            success: false,
            kind: "persistence",
            error: "Failed to emit processed Jira issue batch",
          };
        }
      }

      const stoppedAfterEmit = refreshStopReason();
      if (stoppedAfterEmit) return stoppedAfterEmit;

      issueCount = nextIssueCount;
      rawBytes += pageBytes;
      for (const key of pageIssueKeys) issueKeys.add(key);

      if (singlePage || !page.nextCursor) {
        return {
          success: true,
          data: {
            pageCount,
            issueCount,
            rawBytes,
            ...(singlePage && {
              nextCursor: page.nextCursor,
              reportedTotal: page.reportedTotal,
            }),
          },
        };
      }
      cursor = page.nextCursor;
    }
  }
}

function validateCommand(
  command: FetchProcessedBoardIssuesCommand,
):
  | Extract<FetchProcessedBoardIssuesResult, { kind: "configuration" }>
  | undefined {
  const { budget, query, workflow } = command;
  const positiveIntegerBudgets = [
    budget.maxPages,
    budget.maxIssues,
    budget.maxRawBytes,
  ];
  const valid =
    query.boardId.trim().length > 0 &&
    Number.isInteger(query.periodDays) &&
    query.periodDays > 0 &&
    query.periodDays <= 365 &&
    workflow.stages.length > 0 &&
    positiveIntegerBudgets.every(
      (value) => Number.isInteger(value) && value > 0,
    ) &&
    !Number.isNaN(budget.deadline.getTime());

  if (valid) return undefined;
  return {
    success: false,
    kind: "configuration",
    error: "Invalid Jira board refresh configuration",
  };
}

function serializeCursor(cursor: JiraPageCursor): string {
  return cursor.kind === "server-offset"
    ? `server-offset:${cursor.startAt}`
    : `cloud-token:${cursor.nextPageToken}`;
}

function paginationFailure(
  error: string,
): Extract<FetchProcessedBoardIssuesResult, { kind: "fetch" }> {
  return { success: false, kind: "fetch", category: "pagination", error };
}

function budgetFailure(
  limit: Extract<FetchProcessedBoardIssuesResult, { kind: "budget" }>["limit"],
): Extract<FetchProcessedBoardIssuesResult, { kind: "budget" }> {
  return {
    success: false,
    kind: "budget",
    limit,
    error: `Jira board refresh exceeded its ${limit} budget`,
  };
}
