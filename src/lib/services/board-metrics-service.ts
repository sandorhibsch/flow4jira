import type { BoardConfig, RepositoryResult } from '@/lib/repositories/board-config.types';
import type {
  BoardMetricsIssueLoader,
  BoardMetricsOperations,
  RefreshBoardMetricsResult
} from './board-metrics.contracts';
import type { IBoardConfigRepository } from '../repositories/board-config.repository';

export class BoardMetricsService implements BoardMetricsOperations {
  constructor(
    private readonly repository: Pick<IBoardConfigRepository, 'findByBoardId' | 'save'>,
    private readonly loadIssues: BoardMetricsIssueLoader
  ) { }

  async load(boardId: string): Promise<RepositoryResult<BoardConfig | null>> {
    if (!boardId) return { success: false, error: 'Board ID is required' };
    try {
      return await this.repository.findByBoardId(boardId);
    } catch {
      return { success: false, error: 'Failed to load board configuration' };
    }
  }

  async refresh(board: BoardConfig, periodDays: number, signal?: AbortSignal): Promise<RefreshBoardMetricsResult> {
    if (
      !board.metadata.boardId ||
      !Number.isInteger(periodDays) ||
      periodDays < 1 ||
      periodDays > 365
    ) {
      return {
        success: false,
        kind: 'configuration',
        error: 'A board ID and analysis period between 1 and 365 days are required'
      };
    }

    const cancelled = { success: false, kind: 'cancelled', error: 'Board refresh cancelled' } as const;
    if (signal?.aborted) return cancelled;
    let issueLoadResult;
    try {
      issueLoadResult = await this.loadIssues({
        boardId: board.metadata.boardId, periodDays, workflow: board.workflow
      }, signal);
    } catch {
      if (signal?.aborted) return cancelled;
      return { success: false, kind: 'fetch', error: 'Failed to fetch flow metrics' };
    }
    if (signal?.aborted) return cancelled;
    if (!issueLoadResult.success) return issueLoadResult;

    try {
      const saved = await this.repository.save({
        boardId: board.metadata.boardId,
        boardName: board.metadata.boardName,
        boardType: board.metadata.boardType,
        periodDays,
        workflow: board.workflow,
        processedIssues: issueLoadResult.data
      });
      return saved.success ? saved : { ...saved, kind: 'persistence' };
    } catch {
      return { success: false, kind: 'persistence', error: 'Failed to save processed issues' };
    }
  }
}
