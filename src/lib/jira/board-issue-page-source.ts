import type { JiraIssue } from "./jira-types";

export type JiraPageCursor =
  | { kind: "server-offset"; startAt: number }
  | { kind: "cloud-token"; nextPageToken: string };

export interface BoardIssueQuery {
  boardId: string;
  periodDays: number;
}

export interface JiraIssuePage {
  issues: JiraIssue[];
  nextCursor?: JiraPageCursor;
  reportedTotal?: number;
  estimatedBytes?: number;
}

export interface BoardIssuePageSource {
  fetchPage(
    query: BoardIssueQuery,
    cursor: JiraPageCursor | undefined,
    signal: AbortSignal,
  ): Promise<JiraIssuePage>;
}
