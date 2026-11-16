import type { JiraIssue } from "@/lib/jira/jira-types";

const STATUS_SEQUENCE = [
  "Backlog",
  "In Progress",
  "Deployed",
  "Test",
  "Done",
] as const;

export interface LargeJiraBoardFixtureOptions {
  historiesPerIssue?: number;
}

export function createLargeJiraBoardFixture(
  issueCount: number,
  { historiesPerIssue = 12 }: LargeJiraBoardFixtureOptions = {},
): JiraIssue[] {
  return Array.from({ length: issueCount }, (_, index) =>
    createLargeJiraIssue(index, historiesPerIssue),
  );
}

function createLargeJiraIssue(
  index: number,
  historiesPerIssue: number,
): JiraIssue {
  const issueNumber = index + 1;
  const key = `LOAD-${issueNumber}`;

  return {
    expand: "changelog",
    id: String(100_000 + issueNumber),
    key,
    self: `https://jira.example.com/rest/api/3/issue/${key}`,
    fields: {
      summary: `Synthetic delivery issue ${issueNumber} with a representative summary`,
      created: "2024-01-01T09:00:00.000Z",
      resolutiondate: issueNumber % 3 === 0 ? "2024-02-01T09:00:00.000Z" : null,
      issuetype: {
        self: "https://jira.example.com/rest/api/3/issuetype/10001",
        id: "10001",
        description: "A user story delivered by the product team",
        iconUrl: "https://jira.example.com/images/icons/issuetypes/story.svg",
        name: "Story",
        subtask: false,
        avatarId: 10315,
      },
      status: {
        self: "https://jira.example.com/rest/api/3/status/3",
        description: "Work is currently in progress",
        iconUrl:
          "https://jira.example.com/images/icons/statuses/inprogress.png",
        name: "In Progress",
        id: "3",
        statusCategory: {
          self: "https://jira.example.com/rest/api/3/statuscategory/4",
          id: 4,
          key: "indeterminate",
          colorName: "yellow",
          name: "In Progress",
        },
      },
    },
    changelog: {
      self: `https://jira.example.com/rest/api/3/issue/${key}/changelog`,
      maxResults: historiesPerIssue,
      startAt: 0,
      total: historiesPerIssue,
      isLast: true,
      histories: Array.from(
        { length: historiesPerIssue },
        (_, historyIndex) => {
          const status =
            STATUS_SEQUENCE[historyIndex % STATUS_SEQUENCE.length] ?? "Backlog";
          const previousStatus =
            STATUS_SEQUENCE[
              (historyIndex + STATUS_SEQUENCE.length - 1) %
                STATUS_SEQUENCE.length
            ] ?? "Backlog";

          return {
            id: `${issueNumber}-${historyIndex + 1}`,
            created: new Date(
              Date.UTC(2024, 0, historyIndex + 2, 9),
            ).toISOString(),
            author: {
              displayName: `Synthetic Jira User ${historyIndex % 5}`,
              emailAddress: `jira-user-${historyIndex % 5}@example.com`,
            },
            items: [
              {
                field: "status",
                fieldtype: "jira",
                fieldId: "status",
                from: String(historyIndex),
                fromString: previousStatus,
                to: String(historyIndex + 1),
                toString: status,
              },
              {
                field: "assignee",
                fieldtype: "jira",
                fieldId: "assignee",
                from: `account-${historyIndex % 5}`,
                fromString: `Synthetic Jira User ${historyIndex % 5}`,
                to: `account-${(historyIndex + 1) % 5}`,
                toString: `Synthetic Jira User ${(historyIndex + 1) % 5}`,
              },
              {
                field: "description",
                fieldtype: "jira",
                fieldId: "description",
                from: null,
                fromString:
                  "Previous acceptance criteria and implementation notes",
                to: null,
                toString:
                  "Updated acceptance criteria and implementation notes",
              },
            ],
          };
        },
      ),
    },
  };
}
