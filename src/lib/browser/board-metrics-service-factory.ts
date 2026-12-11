import { createProcessedBoardIssueLoader } from '@/lib/api/processed-board-page-provider';
import {
  getBoardConfigClient,
  isServerPersistenceMode
} from '@/lib/repositories/client/board-config-client-factory';
import { getJiraConfigFromLocalStorage } from '@/lib/repositories/jira-config.local.repository';
import { BoardMetricsService } from '@/lib/services/board-metrics-service';
import type { BoardMetricsOperations } from '@/lib/services/board-metrics.contracts';
import { ServerBoardMetricsService } from './server-board-metrics-service';

export function getBoardMetricsService(): BoardMetricsOperations {
  const repository = getBoardConfigClient();
  return isServerPersistenceMode()
    ? new ServerBoardMetricsService(repository)
    : new BoardMetricsService(repository, createProcessedBoardIssueLoader(getJiraConfigFromLocalStorage));
}
