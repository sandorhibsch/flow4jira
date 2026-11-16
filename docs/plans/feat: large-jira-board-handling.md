# Deliver bounded Jira board refreshes

Status: ready for implementation.

## Decision

Implement bounded Jira page fetching with server-side issue transformation.

- Jira Cloud and Jira Server/Data Center pagination remain adapter concerns.
- Raw Jira issues and changelogs never cross the browser-facing boundary.
- Each raw page is transformed before the next page is fetched.
- Browser/local persistence receives compact processed batches.
- Server persistence fetches, processes, and saves on the server; the browser
  does not upload the completed issue set through `/api/board-config`.
- A refresh replaces the previous result only after every page succeeds.

The raised Nginx body and timeout limits remain temporary operational headroom
until this work is deployed.

## Problem being removed

The current refresh path has two unbounded HTTP boundaries:

```text
browser
  -> POST /api/flow/board
  -> JiraClientBase fetches and concatenates every raw Jira page
  <- one response containing every issue and expanded changelog
  -> browser transforms every raw issue
  -> POST /api/board-config with every processed issue in server mode
```

For a 1,000-2,000 issue board this retains and serializes several copies of the
dataset. The server-mode save request is especially relevant because Nginx's
`client_max_body_size` applies to that browser-to-server upload.

The shared paginator also models every Jira API as offset-based. That is wrong
for current Jira Cloud enhanced APIs, which use `nextPageToken`; Jira
Server/Data Center remains offset-based.

## Desired outcome

A board refresh should:

1. Fetch a bounded Jira page.
2. Normalize only the fields and history needed by the flow domain.
3. Transform that page into `ProcessedFlowIssue` values on the server.
4. Release the raw page before requesting the next page.
5. Continue from a provider-specific cursor.
6. Publish the new result atomically after the final page.

Success criteria:

- Jira Cloud and Server/Data Center both return all matching issues without
  skips or duplicates.
- No application component builds one array containing all raw Jira issues.
- Raw changelogs, author objects, and Jira response metadata are absent from
  browser responses.
- Local mode receives responses bounded by one configured processed batch.
- Server mode does not POST `processedIssues` from the browser to
  `/api/board-config` during refresh.
- A synthetic 2,000-issue refresh completes behind the production-equivalent
  Nginx limits with bounded raw-page memory.
- A failed or cancelled refresh leaves the previously saved board untouched.

## Scope

Included:

- page-oriented Jira ports;
- separate Cloud token and Server offset pagination;
- server-side issue processing;
- compact, typed transport DTOs;
- local-mode processed batches;
- server-mode server-side persistence;
- cancellation, page/issue/deadline budgets, and safe pagination guards;
- tests and load characterization for 100, 1,000, and 2,000 issues.

Excluded from this delivery:

- background jobs or a worker queue;
- scheduled refreshes;
- a general rewrite of every Jira route;
- redesigning the throttler or distributed rate limiting;
- changing metric calculations;
- fetching full paginated changelogs unless a focused verification proves that
  the expanded changelog is incomplete for required status or sprint history;
- removing the legacy `/api/flow/issues` route unless it blocks the new ports.

## Target responsibilities

```text
Browser refresh coordinator
  local mode  -> repeatedly requests compact processed pages, then saves locally
  server mode -> requests one server-owned refresh, then reloads saved board

HTTP route
  validates and maps transport data
  -> RefreshBoardMetrics application service
       -> BoardIssuePageSource
            Cloud adapter: nextPageToken
            Server adapter: startAt
       -> JiraIssueNormalizer
       -> processJiraIssue
       -> ProcessedIssueSink
            local response batch sink
            server atomic persistence sink
```

Responsibilities:

- Jira adapters know URLs, authentication, provider DTOs, and cursors.
- The page source fetches exactly one page per call.
- The application service owns iteration, budgets, cancellation, deduplication,
  transformation, and all-or-nothing completion.
- Persistence adapters own storage and atomic replacement.
- Routes validate HTTP input and serialize application results; they do not
  choose fields, expansion, page size, or pagination rules.
- Browser services coordinate UI state but never process raw Jira issues.

## Proposed contracts

Keep provider response DTOs private to their adapters. Do not extend the current
`JiraSearchResponse` to cover incompatible pagination protocols.

```ts
type JiraPageCursor =
  | { kind: "server-offset"; startAt: number }
  | { kind: "cloud-token"; nextPageToken: string };

interface BoardIssueQuery {
  boardId: string;
  periodDays: number;
}

interface JiraIssuePage {
  issues: JiraIssue[];
  nextCursor?: JiraPageCursor;
  reportedTotal?: number;
  estimatedBytes?: number;
}

interface BoardIssuePageSource {
  fetchPage(
    query: BoardIssueQuery,
    cursor: JiraPageCursor | undefined,
    signal: AbortSignal,
  ): Promise<JiraIssuePage>;
}

interface RefreshBudget {
  maxPages: number;
  maxIssues: number;
  maxRawBytes: number;
  deadline: Date;
}
```

Use an explicit wire representation for processed issues. The existing
`processed-issue.serializer.ts` uses `any` and serializes `createdAt`, while the
domain model uses `created` and `done`; it should not define the new API
contract.

```ts
interface ProcessedFlowIssueDto {
  key: string;
  summary: string;
  issueType: string;
  created: string;
  done?: string;
  currentStageKey: string;
  currentStatus: string;
  flowHistory: Array<{
    stageKey: string;
    enteredAt: string;
    jiraStatus: string;
    isActualCycleStart?: boolean;
  }>;
  url?: string;
  leadTimeDays: number;
  cycleTimeDays: number;
  ageDays: number;
}
```

Stage keys keep the transport compact. The DTO mapper reconstructs stage
references from the request/saved workflow and rejects unknown keys.

## Delivery rules

- Work on local branch `feat/bounded-jira-board-refresh`.
- Use TDD for every contract and behavior change.
- Keep each slice buildable and independently reviewable.
- Run the focused suite during development and the full unit suite, typecheck,
  lint, and coverage before requesting review for each commit.
- Request review before committing, in line with the repository workflow.
- Do not lower the temporary Nginx limits until production verification passes.

## Delivery sequence

### Slice 0 — Establish the baseline

No production behavior change.

Synthetic baseline recorded on 2026-11-16. Each issue contains 12 changelog
histories with status, assignee, and description changes. These measurements are
deterministic JSON byte counts, not compressed transfer sizes:

| Issues | Raw `/api/flow/board` response | Current processed save body |           Compact DTO body |
| -----: | -----------------------------: | --------------------------: | -------------------------: |
|    100 |       902,634 bytes (0.86 MiB) |    128,897 bytes (0.12 MiB) |    77,888 bytes (0.07 MiB) |
|  1,000 |     9,041,650 bytes (8.62 MiB) |  1,291,700 bytes (1.23 MiB) |   781,691 bytes (0.75 MiB) |
|  2,000 |   18,100,976 bytes (17.26 MiB) |  2,586,700 bytes (2.47 MiB) | 1,566,691 bytes (1.49 MiB) |

The processed 1,000-issue save already exceeds Nginx's default 1 MiB incoming
body limit. This supports removing the browser-to-server save from server mode,
not only shrinking the raw Jira response. The observed real Jira Cloud refresh
duration for 1,000+ issues is approximately 100-150 seconds; end-to-end duration
remains an acceptance measurement because synthetic unit timing is not
representative.

The Slice 1 DTO reduces this fixture to roughly 780 bytes per issue by replacing
repeated workflow stage objects with stage keys. A single 2,000-issue DTO body
would still exceed 1 MiB, confirming that local mode needs bounded batches and
server mode should not upload the completed result from the browser.

1. Record the current response sizes and durations for representative 100,
   1,000, and 2,000 issue refreshes.
2. Record both `/api/flow/board` response bytes and server-mode
   `/api/board-config` request bytes.
3. Add synthetic Jira page fixtures with realistic expanded changelogs.
4. Add a deterministic size-characterization test comparing raw Jira JSON with
   the proposed processed DTO. Assert behavior and a conservative maximum size,
   not an environment-specific memory measurement.
5. Capture the current successful behavior as route and service contract tests.

Exit criteria:

- Baseline sizes and durations are written into this document or the PR notes.
- Tests can generate large multi-page responses without contacting Jira.
- Existing behavior is green before refactoring.

Suggested commit: `test: characterize large Jira board refreshes`.

### Slice 1 — Introduce typed processed-issue transport

No pagination behavior change.

1. Add pure `toProcessedFlowIssueDto` and `fromProcessedFlowIssueDto` mappers.
2. Reconstruct workflow stage references by key during deserialization.
3. Cover `created`, optional `done`, flow-history dates, stage keys, optional URL,
   and every calculated metric.
4. Reject malformed dates and unknown stage keys at the boundary.
5. Replace `any` in the refresh transport path; leave unrelated serializer
   consumers unchanged until their own migration.

Tests first:

- complete round trip;
- unfinished issue without `done`;
- multiple history stages;
- unknown stage key;
- invalid date;
- DTO contains no raw changelog or Jira user data.

Exit criterion: processed issues have a compact, lossless, validated wire
contract independent of the storage serializer.

Suggested commit: `refactor: add processed issue transport contract`.

### Slice 2 — Add one-page Jira adapters

Replace fetch-all behavior behind a new port without changing the UI.

1. Add `BoardIssuePageSource` and cursor/page types.
2. Implement Jira Server/Data Center offset paging against the existing board
   endpoint.
3. Implement Jira Cloud token paging against
   `/rest/software/1.0/board/{boardId}/issue`.
4. Move field selection, `expand=changelog`, JQL, and page size into adapter
   policy.
5. Keep Cloud and Server response types private and map each to `JiraIssuePage`.
6. Add abort-signal support to the HTTP transport.

Tests first:

- Server first, middle, and final page;
- Server returns fewer issues than requested;
- Server `total` changes or is absent;
- empty Server page terminates safely;
- Cloud first, middle, and `isLast` page;
- Cloud passes the returned `nextPageToken` exactly once;
- missing or repeated token fails as non-advancing pagination;
- credentials and endpoint selection remain provider-specific;
- aborted requests do not fetch another page.

Exit criterion: both providers fetch exactly one correct page without a shared
offset-only paginator.

Suggested commits:

1. `refactor: introduce Jira board page source`
2. `feat: add token pagination for Jira Cloud boards`

### Slice 3 — Add the server-side page processor

Introduce a pure application service before wiring it to HTTP.

1. Add `FetchProcessedBoardIssues` (or equivalent) that consumes
   `BoardIssuePageSource`.
2. Normalize and process every issue immediately after its page arrives.
3. Emit a compact processed batch before fetching the next page.
4. Release references to the raw page after processing.
5. Track seen issue keys and fail on a non-advancing cursor; do not silently
   duplicate results.
6. Enforce `maxPages`, `maxIssues`, `maxRawBytes`, deadline, and abort signal.
7. Return typed operational failures for configuration, Jira fetch, processing,
   budget, cancellation, and persistence phases.

Tests first with strict hand-written fakes:

- one and multiple pages are processed in order;
- every issue is processed with its own changelog and the supplied workflow;
- a batch is emitted before the next page is requested;
- duplicate issue keys do not produce duplicate output;
- failure or cancellation stops iteration immediately;
- every budget stops at its boundary;
- no partial completion is reported as success;
- provider errors retain a safe status/category without a native `Response`.

Exit criterion: the complete orchestration is covered without HTTP, global
`fetch`, timers, environment variables, or a real Jira instance.

Suggested commit: `feat: process Jira board pages on the server`.

### Slice 4 — Cut over browser/local persistence mode

Return compact processed pages while preserving local-storage ownership.

1. Change the flow route request to include the workflow and an optional cursor.
2. Validate `boardId`, integer `periodDays`, workflow, cursor, and local Jira
   configuration at the route boundary.
3. Fetch and transform one bounded Jira page per HTTP request.
4. Return `ProcessedFlowIssueDto[]` plus the next cursor; never return
   `JiraIssue[]`.
5. Replace `JiraBoardIssueProvider` with a processed-page provider.
6. Update the browser refresh coordinator to request pages sequentially,
   deserialize DTOs, stage them in memory, and save locally only after the final
   page succeeds.
7. Keep the previous local board intact on any failed page.

Route and browser tests:

- invalid commands return 400 without calling Jira;
- Cloud and Server cursor DTOs round-trip safely;
- response contains processed DTOs and no changelog;
- the browser requests the returned cursor and no other cursor;
- progress can be derived from processed count and optional reported total;
- failure on a later page leaves the old local board untouched;
- successful completion performs one local save with the full processed set;
- navigation/cancellation prevents stale refresh results from being saved.

Exit criterion: local mode refreshes large boards using bounded compact HTTP
responses and no browser-side raw issue processing.

Suggested commit: `feat: refresh local boards with processed Jira pages`.

### Slice 5 — Cut over server persistence mode

Remove the large browser-to-server save request.

1. Add a server-owned refresh route/application composition that loads the
   workflow and credentials on the server.
2. Fetch and process all Jira pages on the server.
3. Stage processed results separately from the currently published board.
4. Atomically replace the saved processed result only after the final page
   succeeds.
5. Return refresh metadata and, if needed by the current UI, compact processed
   DTOs; never require the browser to POST the full result to
   `/api/board-config`.
6. Update `BoardMetricsService`/its provider contract so server mode invokes this
   capability and then reloads the saved board.
7. Keep local and server modes behind explicit implementations rather than
   environment branches inside domain logic.

Persistence tests:

- workflow and credentials come from server capabilities;
- the browser request contains neither credentials nor processed issues;
- all pages succeed, then one atomic publication occurs;
- failure on page N preserves the previously published result;
- retry does not append duplicates;
- concurrent refreshes cannot publish mixed versions;
- returned/saved dates survive serialization;
- repository failure is distinguished from Jira and processing failure.

Start with an in-memory staged collection followed by the existing transactional
save if the compact 2,000-issue result fits measured memory comfortably. Add a
database staging table/batch sink only if measurements show that processed-result
memory or transaction size remains material; do not pre-emptively introduce a
job system.

Exit criterion: server mode completes without a large `/api/board-config` POST
from the browser and publishes only complete refreshes.

Suggested commit: `feat: persist server board refreshes server-side`.

### Slice 6 — Remove obsolete fetch-all paths

1. Remove `getAllPagesForQuery` from the board refresh path.
2. Replace or remove `handleFlowRequest` if it has no remaining consumer that
   needs its fetch-all contract.
3. Retire the backward-compatible `JiraClient` alias where touched; it aliases
   `JiraServerClient` and obscures provider-specific behavior.
4. Remove raw-issue response types and old provider methods after all consumers
   move.
5. Decide separately whether `/api/flow/issues` should adopt the new page source
   or be deprecated; do not leave it accidentally using Cloud token APIs with
   offset pagination.

Verification:

- `rg 'getAllPagesForQuery|JiraBoardIssueProvider|handleFlowRequest' src` has only
  intentional remaining matches;
- provider-specific contract tests remain green;
- no route returns raw Jira changelogs for board refresh.

Exit criterion: there is one production board-refresh path and its names reflect
actual responsibilities.

Suggested commit: `refactor: remove raw Jira board fetch path`.

### Slice 7 — Load and production verification

1. Run synthetic 100, 1,000, and 2,000 issue refreshes with realistic history
   sizes for both provider pagination styles.
2. Measure duration, peak process memory, per-response bytes, total transferred
   bytes, Jira request count, and server-mode save size.
3. Run focused contract checks against representative Jira Cloud and Jira
   Server/Data Center instances.
4. Verify behind the same Docker and Nginx topology as production.
5. Confirm cancellation, a Jira 429, a Jira 5xx, and failure on a late page all
   preserve the prior board.
6. Compare results with the baseline for issue count and calculated metrics.
7. Deploy with the temporary Nginx settings still raised, observe at least one
   successful large refresh, and only then consider lowering them.

Final acceptance:

- 2,000 synthetic issues pass in both persistence modes;
- issue keys and metric outputs match the pre-refactor baseline;
- raw response memory is bounded by page size;
- local HTTP responses are bounded by processed batch size;
- server mode sends no large processed-issue request from the browser;
- production logs show no 413 or proxy timeout during the verification refresh.

## Changelog completeness checkpoint

Before final production acceptance, compare expanded changelog totals with the
history required for a sample of migrated, long-lived Cloud issues.

- If expanded history contains every required status and sprint transition,
  document the verified constraint and finish this delivery.
- If it is truncated, stop and create a separate follow-up plan for the paginated
  issue-changelog endpoint with bounded concurrency. Do not silently ship metrics
  known to use incomplete history.

References:

- [Jira Cloud board API](https://developer.atlassian.com/cloud/jira/software/rest/api-group-board/)
- [Jira Cloud enhanced issue search API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)
- [Jira Cloud issue changelog API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/)
- [Jira Data Center search API](https://developer.atlassian.com/server/jira/platform/rest/v10006/api-group-search/)
