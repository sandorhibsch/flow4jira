import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  processedBoardPageRequestSchema,
  type ProcessedBoardPageDto,
} from "@/lib/api/processed-board-page.contract";
import { toProcessedFlowIssueDto } from "@/lib/api/processed-flow-issue.dto";
import { JiraClientFactory } from "@/lib/jira/jira-client-factory";
import { BOARD_QUERY_POLICY } from "@/lib/jira/jira-board-query-policy";
import {
  FetchProcessedBoardIssues,
  type FetchProcessedBoardIssuesResult,
} from "@/lib/services/fetch-processed-board-issues";

const pageTimeoutMs = 30_000;

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => undefined);
  const parsed = processedBoardPageRequestSchema.safeParse(body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return NextResponse.json(
      {
        success: false,
        error: field
          ? `Invalid board page request field: ${field}`
          : "Invalid board page request",
      },
      { status: 400 },
    );
  }
  const { boardId, periodDays, workflow, config, cursor } = parsed.data;
  const timeout = AbortSignal.timeout(pageTimeoutMs);
  const signal = AbortSignal.any([request.signal, timeout]);
  const service = new FetchProcessedBoardIssues(
    JiraClientFactory.create(config),
  );
  let issues: ProcessedBoardPageDto["issues"] = [];
  const result = await service.executePage(
    {
      query: { boardId, periodDays },
      workflow,
      signal,
      budget: {
        maxPages: 1,
        maxIssues: BOARD_QUERY_POLICY.pageSize,
        maxRawBytes: 8 * 1024 * 1024,
        deadline: new Date(Date.now() + pageTimeoutMs),
      },
    },
    cursor,
    async (batch) => {
      issues = batch.issues.map(toProcessedFlowIssueDto);
    },
  );
  if (!result.success) {
    return toPageErrorResponse(result, timeout.aborted);
  }

  const { nextCursor, reportedTotal } = result.data;
  const data: ProcessedBoardPageDto = { issues, nextCursor, reportedTotal };
  return NextResponse.json({ success: true, data });
}

function toPageErrorResponse(
  result: Extract<FetchProcessedBoardIssuesResult, { success: false }>,
  timedOut: boolean,
) {
  if (timedOut || (result.kind === "budget" && result.limit === "deadline")) {
    return failure("Jira board page timed out", 504);
  }
  if (result.kind === "cancelled") return failure(result.error, 499);
  if (result.kind === "configuration") return failure(result.error, 400);
  if (result.kind === "fetch") {
    const { status, retryAfter } = result;
    if (status === 429) {
      return NextResponse.json(
        { success: false, error: "Jira rate limit exceeded" },
        {
          status,
          headers:
            retryAfter !== undefined &&
            Number.isSafeInteger(retryAfter) &&
            retryAfter >= 0
              ? { "Retry-After": String(retryAfter) }
              : {},
        },
      );
    }
    if (status === 401 || status === 403 || status === 404) {
      return failure(`Jira board request failed (${status})`, status);
    }
    return failure("Failed to fetch Jira board page", 502);
  }
  if (result.kind === "budget") return failure(result.error, 502);
  return failure("Failed to process Jira board page", 500);
}

function failure(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}
