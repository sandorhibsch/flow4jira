import type { JiraConfig } from "./jira-types";
import { JiraClientBase } from "./jira-client-base";

//Mock fetch globally
const originalFetch = global.fetch;
global.fetch = jest.fn();

const mockFetch = global.fetch as jest.MockedFunction<typeof fetch>;
class TestJiraClientBase extends JiraClientBase {
  public async testMakeRequest(...args: Parameters<JiraClientBase['makeRequest']>) {
    return this.makeRequest(...args);
  }

  protected getAuthHeaders() { return {}; }
  protected buildIssueUrl() { return ''; }
  protected buildBoardConfigUrl() { return ''; }
  protected buildStatusUrl() { return ''; }
  searchIssuePage = jest.fn();
  getIssueWithChangelog = jest.fn();
  getBoardConfiguration = jest.fn();
  getStatus = jest.fn();
  testConnection = jest.fn();
  sleep = jest.fn();
}

const JIRA_SERVER_CONFIG: JiraConfig = {
  instanceType: 'server',
  baseUrl: 'https://jira.example.com',
  bearerToken: 'test_token'
}

let client: TestJiraClientBase;

beforeEach(() => {
  jest.clearAllMocks();
  client = new TestJiraClientBase(JIRA_SERVER_CONFIG);

  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
});

afterEach(() => jest.restoreAllMocks());

afterAll(() => {
  global.fetch = originalFetch;
});

describe('Jira base client - API error handling', () => {
  it('should retry with delay if rate limiting occurs', async () => {
    const url = new URL('https://www.example.com');
    // First two responses: 429, then success
    const retryAfter = '1';
    const errorResponse429 = {
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      headers: { get: (name: string) => name === 'retry-after' ? retryAfter : null },
      json: async () => ({})
    } as Response;

    const body = { message: 'request succeeded after retry' };
    const successResponse = {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (name: string) => null },
      json: async () => body
    } as Response;
    mockFetch
      .mockResolvedValueOnce(errorResponse429)
      .mockResolvedValueOnce(errorResponse429)
      .mockResolvedValueOnce(successResponse);

    const result = await client.testMakeRequest(url);

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result).toEqual(body);
  });

  it('should throw error if rate limiting still occurs after 3 retries', async () => {
    const url = new URL('https://www.example.com');
    const retryAfter = '1';
    const errorResponse429 = {
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      headers: { get: (name: string) => name === 'retry-after' ? retryAfter : null },
      json: async () => ({})
    } as Response;

    mockFetch.mockResolvedValue(errorResponse429);

    await expect(client.testMakeRequest(url)).rejects.toThrow('Jira API rate limit exceeded');
    expect(mockFetch).toHaveBeenCalledTimes(4); // 0 + 3 retries
  });

  it('should throw JiraAPIError for any other error codes, with proper message', async () => {
    const url = new URL('https://www.example.com');
    const errorResponse = {
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      headers: { get: (name: string) => null },
      json: async () => ({})
    } as Response;
    mockFetch.mockResolvedValueOnce(errorResponse);

    await expect(client.testMakeRequest(url)).rejects.toThrow('Jira API request failed: 500 Internal Server Error');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('Jira base client - makeRequest success and params', () => {
  it('should call fetch with params', async () => {
    const url = new URL('https://www.example.com');
    const response = {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (name: string) => null },
      json: async () => ({ foo: 'bar' })
    } as Response;
    mockFetch.mockResolvedValueOnce(response);
    const params = { a: '1', b: '2' };
    await client.testMakeRequest(url, params);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const calledUrl = mockFetch.mock.calls[0]![0] as string;
    expect(calledUrl).toContain('a=1');
    expect(calledUrl).toContain('b=2');
  });
});
