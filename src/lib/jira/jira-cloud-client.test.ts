import { JiraCloudClient } from './jira-cloud-client';
import type { JiraConfig } from './jira-types';

const originalFetch = global.fetch;
const fetchDouble = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

const config: JiraConfig = {
  instanceType: 'cloud',
  baseUrl: 'https://example.atlassian.net',
  basicAuth: { email: 'developer@example.com', apiToken: 'secret-token' },
};

function response(body: unknown): Response {
  return { ok: true, status: 200, statusText: 'OK', json: async () => body } as Response;
}

describe('JiraCloudClient contract', () => {
  beforeAll(() => {
    global.fetch = fetchDouble;
  });

  beforeEach(() => {
    fetchDouble.mockReset();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('requires complete Cloud credentials', () => {
    expect(() => new JiraCloudClient({ ...config, basicAuth: undefined })).toThrow(
      'basicAuth with email and apiToken is required for Jira Cloud'
    );
    expect(() => new JiraCloudClient({ ...config, basicAuth: { email: '', apiToken: 'token' } })).toThrow(
      'basicAuth with email and apiToken is required for Jira Cloud'
    );
  });

  it.each([
    ['issue', () => new JiraCloudClient(config).getIssueWithChangelog('FLOW-7'), '/rest/api/3/issue/FLOW-7?fields=summary&expand=changelog'],
    ['board configuration', () => new JiraCloudClient(config).getBoardConfiguration('17'), '/rest/agile/1.0/board/17/configuration'],
    ['status', () => new JiraCloudClient(config).getStatus('10001'), '/rest/api/3/status/10001'],
  ])('uses the Cloud endpoint for %s', async (_name, request, path) => {
    fetchDouble.mockResolvedValueOnce(response({}));

    await request();

    expect(fetchDouble.mock.calls[0]?.[0]).toBe(`https://example.atlassian.net${path}`);
  });

  it('reports connection success and failure without leaking transport errors', async () => {
    const loggerSpy = jest.spyOn(console, 'error').mockImplementation();
    fetchDouble
      .mockResolvedValueOnce(response({ accountId: 'user-1' }))
      .mockRejectedValueOnce(new Error('network unavailable'));
    const client = new JiraCloudClient(config);

    await expect(client.testConnection()).resolves.toBe(true);
    await expect(client.testConnection()).resolves.toBe(false);

    loggerSpy.mockRestore();
  });
});
