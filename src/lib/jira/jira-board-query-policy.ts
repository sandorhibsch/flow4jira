export const BOARD_QUERY_POLICY = {
  pageSize: 100,
  fields: ["summary", "issuetype", "status", "created", "resolutiondate"],
  expand: ["changelog"],
} as const;

export function buildBoardJql(periodDays: number | string): string {
  return `type in standardIssueTypes() and type not in (Epic) and updated>=-${periodDays}d`;
}
