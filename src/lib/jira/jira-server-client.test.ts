// src/lib/jira/jira-server-client.test.ts

import { JiraServerClient } from './jira-server-client';
import type { JiraBoardConfigResponse, JiraConfig, JiraStatusResponse } from './jira-types';

// Mock fetch globally
const originalFetch = global.fetch;
global.fetch = jest.fn();

const mockFetch = global.fetch as jest.MockedFunction<typeof fetch>;

beforeEach(() => {
  jest.clearAllMocks();
  // Reset console.log to avoid noise in tests
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  global.fetch = originalFetch;
});

const TEST_CONFIG: JiraConfig = {
  instanceType: 'server',
  baseUrl: 'https://jira.example.com',
  bearerToken: 'test-token-123'
};

describe('JiraServerClient', () => {
  describe('Constructor', () => {
    it('should create client with config', () => {
      const client = new JiraServerClient(TEST_CONFIG);
      expect(client).toBeInstanceOf(JiraServerClient);
    });
  });

  describe('getBoardConfiguration', () => {
    it('should return board configuration for board ID', async () => {
      const boardConfigResponse: JiraBoardConfigResponse = {
        id: '123',
        name: 'Test Board',
        type: 'scrum',
        columnConfig: {
          columns: [
            {
              name: 'To Do',
              statuses: [{
                id: '1'
              }]
            }
          ]
        }
      }
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => boardConfigResponse } as Response);

      const client = new JiraServerClient(TEST_CONFIG);
      const result = await client.getBoardConfiguration('123');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.name).toBe('Test Board');
      expect(result.columnConfig.columns[0]?.name).toBe('To Do');
      expect(result.columnConfig.columns[0]?.statuses[0]?.id).toBe('1');

    })
  });

  describe('getStatus', () => {
    it('should return status response for actual status', async () => {
      const statusResponse: JiraStatusResponse = {
        id: '1',
        name: 'New',
        statusCategory: {
          name: 'To Do'
        }
      };

      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => statusResponse } as Response);
      const client = new JiraServerClient(TEST_CONFIG);
      const result = await client.getStatus('1');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.name).toBe('New');
      expect(result.statusCategory.name).toBe('To Do')
    })

  });

  describe('getIssueChangelog', () => {
    it('should fetch changelog for specific issue', async () => {
      const mockResponse = {
        key: 'TEST-1',
        self: '',
        fields: { summary: 'Test' },
        changelog: {
          self: '',
          maxResults: 1,
          startAt: 0,
          total: 1,
          isLast: true,
          histories: [{
            id: '1',
            created: '2024-01-01T00:00:00.000Z',
            author: { displayName: 'User', emailAddress: 'user@test.com' },
            items: [{ field: 'status', fieldtype: 'jira', fieldId: 'status', from: '1', fromString: 'Open', to: '2', toString: 'Done' }]
          }]
        }
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const client = new JiraServerClient(TEST_CONFIG);
      const result = await client.getIssueWithChangelog('TEST-1');

      expect(mockFetch).toHaveBeenCalledTimes(1);

      const callUrl = mockFetch.mock.calls[0]?.[0] as string;
      expect(callUrl).toContain('/rest/api/latest/issue/TEST-1');
      expect(callUrl).toContain('expand=changelog');

      expect(result.changelog?.histories).toHaveLength(1);
    });
  });

  describe('Error Handling', () => {

    it('should throw JiraApiError with correct status for unauthorized', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid credentials',
      } as Response);

      const client = new JiraServerClient(TEST_CONFIG);

      await expect(
        client.fetchPage({ boardId: '123', periodDays: 30 }, undefined, new AbortController().signal)
      ).rejects.toMatchObject({
        status: 401
      });
    });
  });

  describe('testConnection', () => {
    it('should return true for successful connection', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ displayName: 'Test User' }),
      } as Response);

      const client = new JiraServerClient(TEST_CONFIG);
      const result = await client.testConnection();

      expect(result).toBe(true);

      const callUrl = mockFetch.mock.calls[0]?.[0] as string;
      expect(callUrl).toContain('/rest/api/latest/myself');
    });

    it('should return false for failed connection', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid token',
      } as Response);

      const client = new JiraServerClient(TEST_CONFIG);
      const result = await client.testConnection();

      expect(result).toBe(false);
    });
  });
});
