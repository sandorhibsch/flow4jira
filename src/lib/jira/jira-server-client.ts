import { JiraClientBase } from './jira-client-base';
import type { JiraConfig, JiraIssue, JiraStatusResponse, JiraBoardConfigResponse } from './jira-types';
import { logger } from '../logger';
import type {
  BoardIssuePageSource,
  BoardIssueQuery,
  JiraIssuePage,
  JiraPageCursor
} from './board-issue-page-source';
import { buildBoardJql, BOARD_QUERY_POLICY } from './jira-board-query-policy';

interface JiraServerIssuePageResponse {
  startAt: number;
  maxResults: number;
  total?: number;
  issues: JiraIssue[];
}

/**
 * Jira Server implementation
 * Uses Bearer token authentication and /rest/api/latest endpoints
 */
export class JiraServerClient extends JiraClientBase implements BoardIssuePageSource {
  constructor(config: JiraConfig) {
    super(config);

    if (!config.bearerToken) {
      throw new Error('bearerToken is required for Jira Server');
    }
  }

  protected getAuthHeaders(): Record<string, string> {
    return {
      'Authorization': `Bearer ${this.config.bearerToken}`,
    };
  }

  protected buildSearchUrl(): string {
    return `${this.config.baseUrl}/rest/api/latest/search`;
  }

  protected buildBoardUrl(boardId: string): string {
    return `${this.config.baseUrl}/rest/agile/latest/board/${boardId}/issue`;
  }

  protected buildIssueUrl(issueKey: string): string {
    return `${this.config.baseUrl}/rest/api/latest/issue/${issueKey}`;
  }

  protected buildBoardConfigUrl(boardId: string): string {
    return `${this.config.baseUrl}/rest/agile/latest/board/${boardId}/configuration`;
  }

  protected buildStatusUrl(statusId: string): string {
    return `${this.config.baseUrl}/rest/api/latest/status/${statusId}`;
  }

  async fetchPage(
    query: BoardIssueQuery,
    cursor: JiraPageCursor | undefined,
    signal: AbortSignal
  ): Promise<JiraIssuePage> {
    return this.fetchIssuePage(this.buildBoardUrl(query.boardId), buildBoardJql(query.periodDays), cursor, signal);
  }

  async searchIssuePage(jql: string, cursor: JiraPageCursor | undefined, signal: AbortSignal): Promise<JiraIssuePage> {
    return this.fetchIssuePage(this.buildSearchUrl(), jql, cursor, signal);
  }

  private async fetchIssuePage(url: string, jql: string, cursor: JiraPageCursor | undefined, signal: AbortSignal): Promise<JiraIssuePage> {
    const startAt = this.resolveServerOffset(cursor);
    const response = await this.makeRequest<JiraServerIssuePageResponse>(
      new URL(url),
      {
        jql,
        maxResults: BOARD_QUERY_POLICY.pageSize.toString(),
        fields: BOARD_QUERY_POLICY.fields.join(','),
        expand: BOARD_QUERY_POLICY.expand.join(','),
        startAt: startAt.toString()
      },
      signal
    );

    if (response.startAt !== startAt) {
      throw new Error(
        `Jira Server returned startAt ${response.startAt} for requested offset ${startAt}`
      );
    }

    const nextStartAt = startAt + response.issues.length;
    const hasMore = this.hasMoreServerIssues(response, nextStartAt);

    return {
      issues: response.issues,
      ...(hasMore
        ? { nextCursor: { kind: 'server-offset' as const, startAt: nextStartAt } }
        : {}),
      ...(response.total === undefined ? {} : { reportedTotal: response.total })
    };
  }

  private resolveServerOffset(cursor: JiraPageCursor | undefined): number {
    if (!cursor) return 0;
    if (cursor.kind !== 'server-offset') {
      throw new Error('Jira Server requires a server-offset cursor');
    }
    return cursor.startAt;
  }

  private hasMoreServerIssues(response: JiraServerIssuePageResponse, nextStartAt: number): boolean {
    if (response.issues.length === 0) return false;
    if (response.total !== undefined) return nextStartAt < response.total;
    return response.issues.length >= response.maxResults;
  }

  async getIssueWithChangelog(issueKey: string): Promise<JiraIssue> {
    const params = {
      fields: "summary",
      expand: "changelog"
    };

    const url = new URL(this.buildIssueUrl(issueKey));
    return this.makeRequest<JiraIssue>(url, params);
  }

  async getBoardConfiguration(boardId: string): Promise<JiraBoardConfigResponse> {
    const url = new URL(this.buildBoardConfigUrl(boardId));
    return this.makeRequest<JiraBoardConfigResponse>(url);
  }

  async getStatus(statusId: string): Promise<JiraStatusResponse> {
    const url = new URL(this.buildStatusUrl(statusId));
    return this.makeRequest<JiraStatusResponse>(url);
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.makeRequest(new URL(`${this.config.baseUrl}/rest/api/latest/myself`));
      return true;
    } catch (error) {
      logger.error('Jira Server connection test failed', error);
      return false;
    }
  }
}
