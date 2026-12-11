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

interface JiraCloudIssuePageResponse {
  isLast: boolean;
  nextPageToken?: string | null;
  issues: JiraIssue[];
}

/**
 * Jira Cloud implementation
 * Uses Basic Auth (email + API token) and /rest/api/3 endpoints
 */
export class JiraCloudClient extends JiraClientBase implements BoardIssuePageSource {
  constructor(config: JiraConfig) {
    super(config);

    if (!config.basicAuth || !config.basicAuth.email || !config.basicAuth.apiToken) {
      throw new Error('basicAuth with email and apiToken is required for Jira Cloud');
    }
  }

  protected getAuthHeaders(): Record<string, string> {
    const { email, apiToken } = this.config.basicAuth!;
    const auth = Buffer.from(`${email}:${apiToken}`).toString('base64');

    return {
      'Authorization': `Basic ${auth}`,
    };
  }

  protected buildSearchUrl(): string {
    return `${this.config.baseUrl}/rest/api/3/search/jql`;
  }

  private buildEnhancedBoardUrl(boardId: string): string {
    return `${this.config.baseUrl}/rest/software/1.0/board/${boardId}/issue`;
  }

  protected buildIssueUrl(issueKey: string): string {
    return `${this.config.baseUrl}/rest/api/3/issue/${issueKey}`;
  }

  protected buildBoardConfigUrl(boardId: string): string {
    return `${this.config.baseUrl}/rest/agile/1.0/board/${boardId}/configuration`;
  }

  protected buildStatusUrl(statusId: string): string {
    return `${this.config.baseUrl}/rest/api/3/status/${statusId}`;
  }

  async fetchPage(
    query: BoardIssueQuery,
    cursor: JiraPageCursor | undefined,
    signal: AbortSignal
  ): Promise<JiraIssuePage> {
    return this.fetchIssuePage(this.buildEnhancedBoardUrl(query.boardId), buildBoardJql(query.periodDays), cursor, signal);
  }

  async searchIssuePage(jql: string, cursor: JiraPageCursor | undefined, signal: AbortSignal): Promise<JiraIssuePage> {
    return this.fetchIssuePage(this.buildSearchUrl(), jql, cursor, signal);
  }

  private async fetchIssuePage(url: string, jql: string, cursor: JiraPageCursor | undefined, signal: AbortSignal): Promise<JiraIssuePage> {
    const currentToken = this.resolveCloudToken(cursor);
    const response = await this.makeRequest<JiraCloudIssuePageResponse>(
      new URL(url),
      {
        jql,
        maxResults: BOARD_QUERY_POLICY.pageSize.toString(),
        fields: BOARD_QUERY_POLICY.fields.join(','),
        expand: BOARD_QUERY_POLICY.expand.join(','),
        ...(currentToken ? { nextPageToken: currentToken } : {})
      },
      signal
    );

    if (response.isLast) return { issues: response.issues };

    const nextPageToken = response.nextPageToken;
    if (typeof nextPageToken !== 'string' || nextPageToken.length === 0) {
      throw new Error('Jira Cloud returned a non-final page without a nextPageToken');
    }
    if (nextPageToken === currentToken) {
      throw new Error('Jira Cloud returned a non-advancing nextPageToken');
    }

    return {
      issues: response.issues,
      nextCursor: { kind: 'cloud-token', nextPageToken }
    };
  }

  private resolveCloudToken(cursor: JiraPageCursor | undefined): string | undefined {
    if (!cursor) return undefined;
    if (cursor.kind !== 'cloud-token') {
      throw new Error('Jira Cloud requires a cloud-token cursor');
    }
    return cursor.nextPageToken;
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
      await this.makeRequest(new URL(`${this.config.baseUrl}/rest/api/3/myself`));
      return true;
    } catch (error) {
      logger.error('Jira Cloud connection test failed', error);
      return false;
    }
  }
}
