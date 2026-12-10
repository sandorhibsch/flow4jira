import { JiraBoardIssueProvider, legacyBoardIssues } from '@/lib/api/jira-board-issue-provider';
import { createProcessedBoardIssueLoader } from '@/lib/api/processed-board-page-provider';
import { processJiraIssue } from '@/lib/flow/processor';
import {
  getBoardConfigClient,
  isServerPersistenceMode
} from '@/lib/repositories/client/board-config-client-factory';
import { getJiraConfigFromLocalStorage } from '@/lib/repositories/jira-config.local.repository';
import { BoardMetricsService } from '@/lib/services/board-metrics-service';
import type { BoardMetricsOperations } from '@/lib/services/board-metrics.contracts';

export function getBoardMetricsService(): BoardMetricsOperations {
  const loadIssues = isServerPersistenceMode()
    ? legacyBoardIssues(new JiraBoardIssueProvider(), processJiraIssue)
    : createProcessedBoardIssueLoader(getJiraConfigFromLocalStorage);
  return new BoardMetricsService(getBoardConfigClient(), loadIssues);
}
