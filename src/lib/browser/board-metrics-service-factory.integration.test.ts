import { getBoardMetricsService } from './board-metrics-service-factory';
import {
  getBoardConfigClient,
  isServerPersistenceMode
} from '@/lib/repositories/client/board-config-client-factory';
import { getJiraConfigFromLocalStorage } from '@/lib/repositories/jira-config.local.repository';
import { createBoardConfig, createMockProcessedIssue } from '@/lib/testutils/create-mocks';
import { toProcessedFlowIssueDto } from '@/lib/api/processed-flow-issue.dto';

jest.mock('@/lib/repositories/client/board-config-client-factory', () => ({
  getBoardConfigClient: jest.fn(),
  isServerPersistenceMode: jest.fn()
}));
jest.mock('@/lib/repositories/jira-config.local.repository', () => ({
  getJiraConfigFromLocalStorage: jest.fn()
}));

describe('board metrics browser wiring', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it.each([true, false])(
    'selects credentials at the adapter boundary (server=%s)',
    async (server) => {
      const board = createBoardConfig();
      const fetchResponse = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, data: { issues: [] } })
      });
      globalThis.fetch = fetchResponse;
      const credentials = {
        instanceType: 'server' as const,
        baseUrl: 'https://jira.example.com',
        bearerToken: 'test-token'
      };
      jest.mocked(isServerPersistenceMode).mockReturnValue(server);
      jest.mocked(getJiraConfigFromLocalStorage).mockReturnValue(credentials);
      const repository = {
        findByBoardId: jest.fn(),
        save: jest.fn().mockResolvedValue({ success: true, data: board })
      };
      jest
        .mocked(getBoardConfigClient)
        .mockReturnValue(repository as unknown as ReturnType<typeof getBoardConfigClient>);
      await getBoardMetricsService().refresh(board, 30);
      const body = JSON.parse(fetchResponse.mock.calls[0]![1].body);
      expect(body).toEqual({
        boardId: board.metadata.boardId,
        periodDays: 30,
        ...(server ? {} : { config: credentials, workflow: board.workflow })
      });
      expect(fetchResponse.mock.calls[0]![0]).toBe(server ? '/api/flow/board' : '/api/flow/board/page');
      expect(getJiraConfigFromLocalStorage).toHaveBeenCalledTimes(server ? 0 : 1);
    }
  );

  const continuation = { kind: 'cloud-token', nextPageToken: 'next+/=' };

  function localRefresh() {
    jest.mocked(isServerPersistenceMode).mockReturnValue(false);
    jest.mocked(getJiraConfigFromLocalStorage).mockReturnValue({
      instanceType: 'cloud',
      baseUrl: 'https://jira.example.com',
      basicAuth: { email: 'jira@example.com', apiToken: 'test-token' }
    });
    const board = createBoardConfig();
    const repository = {
      findByBoardId: jest.fn().mockResolvedValue({ success: true, data: board }),
      save: jest.fn().mockResolvedValue({ success: true, data: board }),
    };
    jest.mocked(getBoardConfigClient).mockReturnValue(
      repository as unknown as ReturnType<typeof getBoardConfigClient>
    );
    const issue = toProcessedFlowIssueDto(createMockProcessedIssue({ key: 'FLOW-1' }));
    const first = Response.json({ success: true, data: { issues: [issue], nextCursor: continuation } });
    const fetchResponse = jest.fn().mockResolvedValueOnce(first);
    globalThis.fetch = fetchResponse;
    return { board, repository, issue, fetchResponse, service: getBoardMetricsService() };
  }

  it('passes the returned cursor and saves once with all decoded issues', async () => {
    const { board, repository, issue, fetchResponse, service } = localRefresh();
    fetchResponse.mockImplementationOnce(async () => {
      expect(repository.save).not.toHaveBeenCalled();
      return Response.json({ success: true, data: { issues: [{ ...issue, key: 'FLOW-2' }] } });
    });

    expect(await service.refresh(board, 30)).toMatchObject({ success: true });
    expect(fetchResponse.mock.calls.map(([, options]) => JSON.parse(options.body).cursor)).toEqual([
      undefined, continuation,
    ]);
    expect(repository.save).toHaveBeenCalledTimes(1);
    const savedIssues = repository.save.mock.calls[0]?.[0].processedIssues;
    expect(savedIssues.map(({ key }: { key: string }) => key)).toEqual(['FLOW-1', 'FLOW-2']);
    expect(savedIssues[0].created).toEqual(new Date(issue.created));
    expect(savedIssues[0].currentStage).toBe(board.workflow.stages[0]);
  });

  it('preserves the prior board when a later page fails', async () => {
    const { board, repository, fetchResponse, service } = localRefresh();
    fetchResponse.mockResolvedValueOnce(Response.json(
      { success: false, error: 'Jira unavailable' }, { status: 502 }
    ));

    expect(await service.refresh(board, 30)).toEqual({
      success: false, kind: 'fetch', error: 'Jira unavailable'
    });
    expect(repository.save).not.toHaveBeenCalled();
    expect(await service.load(board.metadata.boardId)).toEqual({ success: true, data: board });
  });

  it('rejects a cursor loop without saving or making a third request', async () => {
    const { board, repository, fetchResponse, service } = localRefresh();
    fetchResponse.mockResolvedValueOnce(Response.json({
      success: true, data: { issues: [], nextCursor: continuation }
    }));

    expect(await service.refresh(board, 30)).toMatchObject({ success: false, kind: 'fetch' });
    expect(fetchResponse).toHaveBeenCalledTimes(2);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('rejects an invalid DTO on the final page without saving', async () => {
    const { board, repository, issue, fetchResponse, service } = localRefresh();
    fetchResponse.mockResolvedValueOnce(Response.json({
      success: true, data: { issues: [{ ...issue, currentStageKey: 'unknown' }] }
    }));

    expect(await service.refresh(board, 30)).toMatchObject({ success: false, kind: 'processing' });
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('discards staged issues when cancellation happens while waiting for the last page', async () => {
    const { board, repository, fetchResponse, service } = localRefresh();
    const controller = new AbortController();
    fetchResponse.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ success: true, data: { issues: [] } });
    });

    expect(await service.refresh(board, 30, controller.signal)).toMatchObject({
      success: false, kind: 'cancelled'
    });
    expect(fetchResponse.mock.calls[1]?.[1].signal).toBe(controller.signal);
    expect(repository.save).not.toHaveBeenCalled();
  });
});
