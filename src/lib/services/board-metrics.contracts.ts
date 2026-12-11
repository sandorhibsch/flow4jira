import type { JiraIssue } from '@/lib/jira/jira-types';
import type { ProcessedFlowIssue } from '@/lib/flow/flow-types';
import type { WorkflowDefinition } from '@/lib/jira/workflow-config';
import type { BoardConfig, RepositoryResult } from '@/lib/repositories/board-config.types';

export interface JiraIssueSource {
  fetchIssues(query: {
    boardId: string;
    periodDays: number;
  }): Promise<RepositoryResult<JiraIssue[]>>;
}

type IssueLoadFailure = {
  success: false;
  kind: 'configuration' | 'fetch' | 'processing' | 'cancelled';
  error: string;
};

export type BoardMetricsIssueLoader = (
  query: { boardId: string; periodDays: number; workflow: WorkflowDefinition },
  signal?: AbortSignal
) => Promise<{ success: true; data: ProcessedFlowIssue[] } | IssueLoadFailure>;

/** Expected operational failures are returned as results, including adapter exceptions. */
export type RefreshBoardMetricsResult =
  | { success: true; data: BoardConfig }
  | IssueLoadFailure
  | { success: false; kind: 'persistence' | 'budget' | 'not-found'; error: string };

export interface BoardMetricsOperations {
  load(boardId: string): Promise<RepositoryResult<BoardConfig | null>>;
  refresh(board: BoardConfig, periodDays: number, signal?: AbortSignal): Promise<RefreshBoardMetricsResult>;
}
