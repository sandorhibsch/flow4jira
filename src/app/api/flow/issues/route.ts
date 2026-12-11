import { NextResponse, type NextRequest } from "next/server";
import type { JiraPageCursor } from "@/lib/jira/board-issue-page-source";
import { JiraApiError } from "@/lib/jira/jira-client-base";
import { JiraClientFactory } from "@/lib/jira/jira-client-factory";
import type { JiraInstanceType } from "@/lib/jira/jira-types";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const jql = params.get("jql") || "updated>=-1d";
  try {
    const config = JiraClientFactory.createConfigFromEnv();
    const cursor = readCursor(params, config.instanceType);
    if (cursor === null) {
      return NextResponse.json(
        { success: false, error: "Invalid Jira search cursor" },
        { status: 400 },
      );
    }

    const client = JiraClientFactory.create(config);
    const data = await client.searchIssuePage(jql, cursor, request.signal);
    return NextResponse.json({
      success: true,
      data,
      metadata: { timestamp: new Date().toISOString(), query: `JQL: ${jql}` },
    });
  } catch (error) {
    if (error instanceof JiraApiError) {
      return NextResponse.json(
        {
          success: false,
          error: `Jira API Error: ${error.message}`,
          details: { status: error.status },
        },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { success: false, error: "Failed to fetch Jira issue page" },
      { status: 500 },
    );
  }
}

function readCursor(
  params: URLSearchParams,
  instanceType: JiraInstanceType,
): JiraPageCursor | undefined | null {
  const offsets = params.getAll("startAt");
  const tokens = params.getAll("nextPageToken");
  if (offsets.length + tokens.length === 0) return undefined;
  if (offsets.length + tokens.length !== 1) return null;

  const [offset] = offsets;
  if (
    instanceType === "server" &&
    offset !== undefined &&
    /^\d+$/.test(offset)
  ) {
    const startAt = Number(offset);
    if (Number.isSafeInteger(startAt))
      return { kind: "server-offset", startAt };
  }
  const [nextPageToken] = tokens;
  if (instanceType === "cloud" && nextPageToken?.trim()) {
    return { kind: "cloud-token", nextPageToken };
  }
  return null;
}
