import { z } from "zod";
import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import type { JiraPageCursor } from "@/lib/jira/board-issue-page-source";
import type { JiraConfig } from "@/lib/jira/jira-types";
import type { BoardMetricsIssueLoader } from "@/lib/services/board-metrics.contracts";
import { jiraPageCursorSchema } from "./processed-board-page.contract";
import { fromProcessedFlowIssueDto } from "./processed-flow-issue.dto";

const pageResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    issues: z.array(z.unknown()),
    nextCursor: jiraPageCursorSchema.optional(),
    reportedTotal: z.number().int().nonnegative().optional(),
  }),
});
const errorResponseSchema = z.object({ error: z.string() });
const maxPagesPerRefresh = 100;

type PageRequest = Parameters<BoardMetricsIssueLoader>[0] & {
  config: JiraConfig;
  cursor?: JiraPageCursor;
};

export function createProcessedBoardIssueLoader(
  getCredentials: () => JiraConfig | null,
  fetchResponse: typeof fetch = (input, init) => fetch(input, init),
): BoardMetricsIssueLoader {
  return async (query, signal) => {
    const config = getCredentials();
    if (!config) {
      return {
        success: false,
        kind: "configuration",
        error: "Jira configuration is required",
      };
    }

    const issues: ProcessedFlowIssue[] = [];
    const issueKeys = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: JiraPageCursor | undefined;

    for (let pageNumber = 0; pageNumber < maxPagesPerRefresh; pageNumber += 1) {
      const page = await requestProcessedPage(
        fetchResponse,
        { ...query, config, cursor },
        signal,
      );
      if (!page.success) return page;

      for (const [index, dto] of page.data.issues.entries()) {
        let issue: ProcessedFlowIssue;
        try {
          issue = fromProcessedFlowIssueDto(dto, query.workflow);
        } catch (error) {
          const field =
            error instanceof z.ZodError
              ? error.issues[0]?.path.join(".")
              : undefined;
          const reason =
            error instanceof z.ZodError
              ? field
                ? `invalid ${field}`
                : "invalid issue format"
              : "workflow stage lookup failed";
          return {
            success: false,
            kind: "processing",
            error: `Invalid processed Jira issues (page ${pageNumber + 1}, issue ${index + 1}): ${reason}`,
          };
        }
        if (issueKeys.has(issue.key)) {
          return {
            success: false,
            kind: "fetch",
            error: `Jira returned duplicate issue key ${issue.key}`,
          };
        }
        issues.push(issue);
        issueKeys.add(issue.key);
      }

      cursor = page.data.nextCursor;
      if (!cursor) return { success: true, data: issues };
      const cursorKey = JSON.stringify(cursor);
      if (seenCursors.has(cursorKey)) {
        return {
          success: false,
          kind: "fetch",
          error: "Jira returned a repeated page cursor",
        };
      }
      seenCursors.add(cursorKey);
    }

    return {
      success: false,
      kind: "fetch",
      error: "Jira board refresh exceeded its page limit",
    };
  };
}

async function requestProcessedPage(
  fetchResponse: typeof fetch,
  request: PageRequest,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const response = await fetchResponse("/api/flow/board/page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  const body: unknown = await response.json();
  signal?.throwIfAborted();
  const page = pageResponseSchema.safeParse(body);
  if (!response.ok || !page.success) {
    const error = errorResponseSchema.safeParse(body);
    return {
      success: false,
      kind: "fetch",
      error: error.success
        ? error.data.error
        : "Failed to fetch processed Jira page",
    } as const;
  }
  return page.data;
}
