import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { JiraClientFactory } from "@/lib/jira/jira-client-factory";
import { BoardConfigPgRepository } from "@/lib/repositories/board-config.pg.repository";
import { RefreshServerBoard } from "@/lib/services/refresh-server-board";

const refreshRequest = z
  .object({
    boardId: z.string().regex(/^\d+$/),
    periodDays: z.number().int().min(1).max(365),
  })
  .strict();

const refreshTimeoutMs = 5 * 60_000;

export async function POST(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_PERSISTENCE_MODE !== "server") {
    return NextResponse.json(
      {
        success: false,
        kind: "not-found",
        error: "Server refresh is unavailable",
      },
      { status: 404 },
    );
  }

  const parsed = refreshRequest.safeParse(
    await request.json().catch(() => undefined),
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        kind: "configuration",
        error: "Invalid board refresh request",
      },
      { status: 400 },
    );
  }

  const timeout = AbortSignal.timeout(refreshTimeoutMs);
  const refresh = new RefreshServerBoard(new BoardConfigPgRepository(), () =>
    JiraClientFactory.create(JiraClientFactory.createConfigFromEnv()),
  );
  const result = await refresh.execute({
    query: parsed.data,
    signal: AbortSignal.any([request.signal, timeout]),
    budget: {
      maxPages: 100,
      maxIssues: 10_000,
      maxRawBytes: 128 * 1024 * 1024,
      deadline: new Date(Date.now() + refreshTimeoutMs),
    },
  });
  if (result.success) return NextResponse.json(result);
  if (
    timeout.aborted ||
    (result.kind === "budget" && result.limit === "deadline")
  ) {
    return NextResponse.json(
      { success: false, kind: "budget", error: "Jira board refresh timed out" },
      { status: 504 },
    );
  }
  if (result.kind === "fetch") {
    const status = result.status === 429 ? 429 : 502;
    const retryAfter = result.retryAfter;
    const headers =
      status === 429 &&
      retryAfter !== undefined &&
      Number.isSafeInteger(retryAfter) &&
      retryAfter >= 0
        ? { "Retry-After": String(retryAfter) }
        : undefined;
    const error =
      status === 429
        ? "Jira rate limit exceeded"
        : result.category === "pagination"
          ? result.error
          : "Failed to fetch Jira board issues";
    return NextResponse.json(
      { success: false, kind: result.kind, error },
      { status, headers },
    );
  }

  const status = {
    "not-found": 404,
    cancelled: 499,
    budget: 502,
    configuration: 500,
    processing: 500,
    persistence: 500,
  }[result.kind];
  return NextResponse.json(result, { status });
}
