import { getBoardMetricsService } from './board-metrics-service-factory';
import {
  getBoardConfigClient,
  isServerPersistenceMode
} from '@/lib/repositories/client/board-config-client-factory';
import { getJiraConfigFromLocalStorage } from '@/lib/repositories/jira-config.local.repository';
import { createBoardConfig, createMockProcessedIssue } from '@/lib/testutils/create-mocks';
import { toProcessedFlowIssueDto } from '@/lib/api/processed-flow-issue.dto';
import { BoardConfigClientServer } from '@/lib/repositories/client/boardconfig-client-server';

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

  it(
    'sends browser credentials and workflow for local refresh',
    async () => {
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
      jest.mocked(isServerPersistenceMode).mockReturnValue(false);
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
        config: credentials,
        workflow: board.workflow
      });
      expect(fetchResponse.mock.calls[0]![0]).toBe('/api/flow/board/page');
      expect(getJiraConfigFromLocalStorage).toHaveBeenCalledTimes(1);
    }
  );

  it('requests server refresh and reloads the published board with its dates', async () => {
    jest.mocked(isServerPersistenceMode).mockReturnValue(true);
    const board = createBoardConfig();
    const issue = createMockProcessedIssue({ done: new Date('2026-08-03T00:00:00Z') });
    const saved = { ...board, metadata: { ...board.metadata, periodDays: 60 }, processedIssues: [issue] };
    const fetchResponse = jest.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { boardId: board.metadata.boardId, periodDays: 60, issueCount: 1, pageCount: 1 } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: saved }));
    globalThis.fetch = fetchResponse;
    jest.mocked(getBoardConfigClient).mockReturnValue(new BoardConfigClientServer());
    const signal = new AbortController().signal;
    const result = await getBoardMetricsService().refresh(board, 60, signal);

    expect(result).toMatchObject({
      success: true,
      data: {
        metadata: { periodDays: 60, updatedAt: saved.metadata.updatedAt },
        processedIssues: [{ created: issue.created, done: issue.done }],
      },
    });
    expect(fetchResponse.mock.calls).toEqual([
      ['/api/board-config/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId: board.metadata.boardId, periodDays: 60 }),
        signal,
      }],
      [`/api/board-config?boardId=${encodeURIComponent(board.metadata.boardId)}`],
    ]);
    expect(getJiraConfigFromLocalStorage).not.toHaveBeenCalled();
  });

  it('returns a server refresh failure without reloading the saved board', async () => {
    jest.mocked(isServerPersistenceMode).mockReturnValue(true);
    const failure = { success: false, kind: 'persistence', error: 'Failed to save refreshed board' };
    const fetchResponse = jest.fn().mockResolvedValueOnce(Response.json(failure, { status: 500 }));
    globalThis.fetch = fetchResponse;
    jest.mocked(getBoardConfigClient).mockReturnValue(new BoardConfigClientServer());

    expect(await getBoardMetricsService().refresh(createBoardConfig(), 60)).toEqual(failure);
    expect(fetchResponse).toHaveBeenCalledTimes(1);
  });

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

  it('passes the returned cursor and saves once, preserving negative cycle time from a later page', async () => {
    const { board, repository, issue, fetchResponse, service } = localRefresh();
    fetchResponse.mockImplementationOnce(async () => {
      expect(repository.save).not.toHaveBeenCalled();
      return Response.json({
        success: true,
        data: { issues: [{ ...issue, key: 'FLOW-2', cycleTimeDays: -2 }] }
      });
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
    expect(savedIssues[1].cycleTimeDays).toBe(-2);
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

    expect(await service.refresh(board, 30)).toEqual({
      success: false,
      kind: 'processing',
      error: 'Invalid processed Jira issues (page 2, issue 1): workflow stage lookup failed'
    });
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('identifies the failing DTO field on a later page without saving', async () => {
    const { board, repository, issue, fetchResponse, service } = localRefresh();
    fetchResponse.mockResolvedValueOnce(Response.json({
      success: true, data: { issues: [{ ...issue, cycleTimeDays: null }] }
    }));

    expect(await service.refresh(board, 30)).toEqual({
      success: false,
      kind: 'processing',
      error: 'Invalid processed Jira issues (page 2, issue 1): invalid cycleTimeDays'
    });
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
