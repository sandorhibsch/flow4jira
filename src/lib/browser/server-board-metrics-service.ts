import { z } from "zod";
import type { BoardConfig } from "@/lib/repositories/board-config.types";
import type { IBoardConfigRepository } from "@/lib/repositories/board-config.repository";
import type {
  BoardMetricsOperations,
  RefreshBoardMetricsResult,
} from "@/lib/services/board-metrics.contracts";

const refreshFailure = z.object({
  success: z.literal(false),
  kind: z.enum([
    "configuration",
    "fetch",
    "processing",
    "persistence",
    "cancelled",
    "budget",
    "not-found",
  ]),
  error: z.string(),
});
const refreshSuccess = z.object({ success: z.literal(true) });
const cancelled = {
  success: false,
  kind: "cancelled",
  error: "Board refresh cancelled",
} as const;
const requestFailed = {
  success: false,
  kind: "fetch",
  error: "Failed to request server board refresh",
} as const;
const reloadFailed = {
  success: false,
  kind: "persistence",
  error: "Failed to reload refreshed board",
} as const;

export class ServerBoardMetricsService implements BoardMetricsOperations {
  constructor(
    private readonly repository: Pick<IBoardConfigRepository, "findByBoardId">,
    private readonly fetchResponse: typeof fetch = (input, init) =>
      fetch(input, init),
  ) {}

  load(boardId: string) {
    return this.repository.findByBoardId(boardId);
  }

  async refresh(
    board: BoardConfig,
    periodDays: number,
    signal?: AbortSignal,
  ): Promise<RefreshBoardMetricsResult> {
    if (signal?.aborted) return cancelled;
    const { boardId } = board.metadata;
    try {
      const response = await this.fetchResponse("/api/board-config/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ boardId, periodDays }),
        signal,
      });
      const body: unknown = await response.json();
      if (signal?.aborted) return cancelled;
      if (!response.ok || !refreshSuccess.safeParse(body).success) {
        const failure = refreshFailure.safeParse(body);
        return failure.success ? failure.data : requestFailed;
      }
    } catch {
      return signal?.aborted ? cancelled : requestFailed;
    }

    try {
      const saved = await this.load(boardId);
      if (signal?.aborted) return cancelled;
      if (!saved.success || !saved.data) return reloadFailed;
      return { success: true, data: saved.data };
    } catch {
      return signal?.aborted ? cancelled : reloadFailed;
    }
  }
}
