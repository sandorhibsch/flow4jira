import type {
  BoardConfig,
  BoardConfigInput,
  RepositoryResult
} from '@/lib/repositories/board-config.types';
import type { BoardMetricsIssueLoader } from './board-metrics.contracts';
import { BoardMetricsService } from './board-metrics-service';
import {
  createBoardConfig,
  createMockProcessedIssue
} from '@/lib/testutils/create-mocks';

class MemoryRepository {
  board: BoardConfig | null = createBoardConfig();
  saves: BoardConfigInput[] = [];
  failure: string | null = null;
  async findByBoardId(id: string): Promise<RepositoryResult<BoardConfig | null>> {
    return this.failure
      ? { success: false, error: this.failure }
      : { success: true, data: this.board?.metadata.boardId === id ? this.board : null };
  }
  async save(input: BoardConfigInput): Promise<RepositoryResult<BoardConfig>> {
    this.saves.push(input);
    if (this.failure) return { success: false, error: this.failure };
    this.board = {
      metadata: {
        boardId: input.boardId,
        boardName: input.boardName,
        boardType: input.boardType,
        periodDays: input.periodDays,
        updatedAt: new Date('2026-10-18')
      },
      workflow: input.workflow,
      processedIssues: input.processedIssues
    };
    return { success: true, data: this.board };
  }
}

describe('BoardMetricsService', () => {
  let repository: MemoryRepository;
  const loadIssues = jest.fn<ReturnType<BoardMetricsIssueLoader>, Parameters<BoardMetricsIssueLoader>>();
  let service: BoardMetricsService;
  const processed = createMockProcessedIssue();
  beforeEach(() => {
    repository = new MemoryRepository();
    loadIssues.mockReset().mockResolvedValue({ success: true, data: [processed] });
    service = new BoardMetricsService(repository, loadIssues);
  });

  it('loads the board identified by the caller', async () => {
    const board = createBoardConfig();
    board.metadata.boardId = 'delivery';
    repository.board = board;
    expect(await service.load('delivery')).toEqual({ success: true, data: board });
  });

  it('loads processed issues for the requested board, period and workflow', async () => {
    const board = createBoardConfig();
    await service.refresh(board, 60);
    expect(loadIssues).toHaveBeenCalledWith(
      { boardId: board.metadata.boardId, periodDays: 60, workflow: board.workflow },
      undefined
    );
  });

  it('saves the processed issues with the refreshed board configuration', async () => {
    const board = createBoardConfig();
    await service.refresh(board, 60);
    expect(repository.saves).toEqual([
      {
        boardId: board.metadata.boardId,
        boardName: board.metadata.boardName,
        boardType: board.metadata.boardType,
        periodDays: 60,
        workflow: board.workflow,
        processedIssues: [processed]
      }
    ]);
  });

  it('returns the snapshot supplied by persistence', async () => {
    const saved = createBoardConfig();
    saved.metadata.updatedAt = new Date('2030-01-01');
    repository.save = async () => ({ success: true, data: saved });
    const refreshed = await service.refresh(createBoardConfig(), 60);
    expect(refreshed).toEqual({ success: true, data: saved });
  });

  it('returns null for a missing board', async () => {
    expect(await service.load('missing')).toEqual({ success: true, data: null });
  });

  it('preserves the load failure reason', async () => {
    repository.failure = 'Database unavailable';
    expect(await service.load('123')).toEqual({ success: false, error: 'Database unavailable' });
  });

  it('normalizes a rejected load', async () => {
    repository.findByBoardId = async () => {
      throw new Error('offline');
    };
    expect(await service.load('123')).toEqual({
      success: false,
      error: 'Failed to load board configuration'
    });
  });

  it('rejects a missing board ID before lookup', async () => {
    const lookup = jest.spyOn(repository, 'findByBoardId');
    expect(await service.load('')).toEqual({ success: false, error: 'Board ID is required' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([0, -1, 366, 1.5, NaN])(
    'rejects invalid period %s before fetching or saving',
    async (period) => {
      expect(await service.refresh(createBoardConfig(), period)).toMatchObject({
        success: false,
        kind: 'configuration'
      });
      expect(loadIssues).not.toHaveBeenCalled();
      expect(repository.saves).toEqual([]);
    }
  );

  it('persists an empty refresh to replace stale results', async () => {
    loadIssues.mockResolvedValueOnce({ success: true, data: [] });
    await service.refresh(createBoardConfig(), 30);
    expect(repository.board?.processedIssues).toEqual([]);
  });

  it('preserves source failures without saving', async () => {
    loadIssues.mockResolvedValueOnce({ success: false, kind: 'fetch', error: 'Jira unavailable' });
    expect(await service.refresh(createBoardConfig(), 30)).toEqual({
      success: false,
      kind: 'fetch',
      error: 'Jira unavailable'
    });
    expect(repository.saves).toEqual([]);
  });

  it('normalizes source exceptions', async () => {
    loadIssues.mockRejectedValueOnce(new Error('offline'));
    expect(await service.refresh(createBoardConfig(), 30)).toEqual({
      success: false,
      kind: 'fetch',
      error: 'Failed to fetch flow metrics'
    });
    expect(repository.saves).toEqual([]);
  });

  it('does not persist partial processing results', async () => {
    loadIssues.mockResolvedValueOnce({ success: false, kind: 'processing', error: 'Invalid processed Jira issues' });
    expect(await service.refresh(createBoardConfig(), 30)).toMatchObject({
      success: false,
      kind: 'processing'
    });
    expect(repository.saves).toEqual([]);
  });

  it('preserves the repository failure reason', async () => {
    repository.failure = 'Storage quota exceeded';
    expect(await service.refresh(createBoardConfig(), 30)).toEqual({
      success: false,
      kind: 'persistence',
      error: 'Storage quota exceeded'
    });
  });

  it('normalizes persistence exceptions', async () => {
    repository.save = async () => {
      throw new Error('offline');
    };
    expect(await service.refresh(createBoardConfig(), 30)).toEqual({
      success: false,
      kind: 'persistence',
      error: 'Failed to save processed issues'
    });
  });
});
