import { createLargeJiraBoardFixture } from "./create-large-jira-board";
import { fakeBoardJiraPage } from "./fake-board-jira";

const issues = createLargeJiraBoardFixture(3);

it("reports Server offsets and total", async () => {
  const url = new URL(
    "http://jira/rest/agile/latest/board/42/issue?maxResults=2&startAt=2",
  );
  expect(await fakeBoardJiraPage(url, issues).json()).toEqual({
    issues: issues.slice(2),
    startAt: 2,
    maxResults: 2,
    total: 3,
  });
});

it("returns a Cloud token and omits it on the final page", async () => {
  const url = new URL(
    "http://jira/rest/software/1.0/board/42/issue?maxResults=2",
  );
  const first = await fakeBoardJiraPage(url, issues).json();
  expect(first).toEqual({
    issues: issues.slice(0, 2),
    isLast: false,
    nextPageToken: "page:2+/",
  });
  url.searchParams.set("nextPageToken", first.nextPageToken);
  expect(await fakeBoardJiraPage(url, issues).json()).toEqual({
    issues: issues.slice(2),
    isLast: true,
  });
  url.searchParams.set("startAt", "2");
  expect(fakeBoardJiraPage(url, issues).status).toBe(400);
});
