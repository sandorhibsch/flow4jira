import type { JiraIssue } from "@/lib/jira/jira-types";

export function fakeBoardJiraPage(url: URL, issues: JiraIssue[]): Response {
  const cloud = /^\/rest\/software\/1\.0\/board\/\d+\/issue$/.test(
    url.pathname,
  );
  const server = /^\/rest\/agile\/latest\/board\/\d+\/issue$/.test(
    url.pathname,
  );
  if (!cloud && !server) return new Response(null, { status: 404 });

  const offset = url.searchParams.get("startAt");
  const token = url.searchParams.get("nextPageToken");
  const start = cloud
    ? token === null
      ? "0"
      : /^page:(\d+)\+\/$/.exec(token)?.[1]
    : offset;
  const maxResults = Number(url.searchParams.get("maxResults"));
  const startAt = Number(start);
  if (
    (cloud && offset !== null) ||
    (server && token !== null) ||
    !start ||
    !/^\d+$/.test(start) ||
    !Number.isSafeInteger(startAt) ||
    !Number.isSafeInteger(maxResults) ||
    maxResults < 1
  )
    return new Response(null, { status: 400 });

  const page = issues.slice(startAt, startAt + maxResults);
  const end = startAt + page.length;
  if (server)
    return Response.json({
      issues: page,
      startAt,
      maxResults,
      total: issues.length,
    });
  const isLast = end >= issues.length;
  return Response.json({
    issues: page,
    isLast,
    ...(isLast ? {} : { nextPageToken: `page:${end}+/` }),
  });
}
