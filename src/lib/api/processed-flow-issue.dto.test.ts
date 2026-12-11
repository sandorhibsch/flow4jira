import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import {
  fromProcessedFlowIssueDto,
  toProcessedFlowIssueDto,
} from "./processed-flow-issue.dto";
import {
  createMockProcessedIssue,
  TEST_WORKFLOW,
} from "@/lib/testutils/create-mocks";

function stage(key: string) {
  const found = TEST_WORKFLOW.stages.find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing test workflow stage ${key}`);
  return found;
}

function completeIssue(): ProcessedFlowIssue {
  return createMockProcessedIssue({
    key: "FLOW-42",
    summary: "Deliver compact issue transport",
    issueType: "Story",
    created: new Date("2026-10-01T08:00:00.000Z"),
    done: new Date("2026-10-05T16:30:00.000Z"),
    currentStage: stage("done"),
    currentStatus: "Done",
    url: "https://jira.example.com/browse/FLOW-42",
    leadTimeDays: 5,
    cycleTimeDays: 3,
    ageDays: 0,
    flowHistory: [
      {
        stage: stage("backlog"),
        enteredAt: new Date("2026-10-01T08:00:00.000Z"),
        jiraStatus: "Backlog",
      },
      {
        stage: stage("dev"),
        enteredAt: new Date("2026-10-02T09:15:00.000Z"),
        jiraStatus: "In Progress",
        isActualCycleStart: true,
      },
      {
        stage: stage("done"),
        enteredAt: new Date("2026-10-05T16:30:00.000Z"),
        jiraStatus: "Done",
      },
    ],
  });
}

describe("ProcessedFlowIssue transport DTO", () => {
  it("round-trips every domain value and restores workflow stage references", () => {
    const issue = completeIssue();

    const restored = fromProcessedFlowIssueDto(
      toProcessedFlowIssueDto(issue),
      TEST_WORKFLOW,
    );

    expect(restored).toEqual(issue);
    expect(restored.currentStage).toBe(stage("done"));
    expect(
      restored.flowHistory.map(({ stage: historyStage }) => historyStage),
    ).toEqual([stage("backlog"), stage("dev"), stage("done")]);
  });

  it("preserves a finite negative cycle time across the transport", () => {
    const issue = { ...completeIssue(), cycleTimeDays: -2 };
    const dto = toProcessedFlowIssueDto(issue);

    expect(dto.cycleTimeDays).toBe(-2);
    expect(fromProcessedFlowIssueDto(dto, TEST_WORKFLOW)).toEqual(issue);
  });

  it.each([NaN, Infinity, -Infinity])(
    "rejects a non-finite cycle time of %s",
    (cycleTimeDays) => {
      expect(() =>
        toProcessedFlowIssueDto({ ...completeIssue(), cycleTimeDays }),
      ).toThrow();
    },
  );

  it("omits optional completion and URL fields for unfinished issues", () => {
    const dto = toProcessedFlowIssueDto(
      createMockProcessedIssue({ done: undefined, url: undefined }),
    );

    expect(dto).not.toHaveProperty("done");
    expect(dto).not.toHaveProperty("url");
    const restored = fromProcessedFlowIssueDto(dto, TEST_WORKFLOW);
    expect(restored).not.toHaveProperty("done");
    expect(restored).not.toHaveProperty("url");
  });

  it.each([
    [
      "current stage",
      (dto: Record<string, unknown>) => ({
        ...dto,
        currentStageKey: "missing",
      }),
    ],
    [
      "history stage",
      (dto: Record<string, unknown>) => ({
        ...dto,
        flowHistory: [
          {
            stageKey: "missing",
            enteredAt: "2026-10-01T08:00:00.000Z",
            jiraStatus: "Unknown",
          },
        ],
      }),
    ],
  ])("rejects an unknown %s key", (_name, mutate) => {
    const dto = toProcessedFlowIssueDto(completeIssue());

    expect(() => fromProcessedFlowIssueDto(mutate(dto), TEST_WORKFLOW)).toThrow(
      /Unknown workflow stage key/,
    );
  });

  it.each([
    [
      "created",
      (dto: Record<string, unknown>) => ({ ...dto, created: "not-a-date" }),
    ],
    [
      "done",
      (dto: Record<string, unknown>) => ({ ...dto, done: "not-a-date" }),
    ],
    [
      "history entry",
      (dto: Record<string, unknown>) => ({
        ...dto,
        flowHistory: [
          {
            stageKey: "backlog",
            enteredAt: "not-a-date",
            jiraStatus: "Backlog",
          },
        ],
      }),
    ],
  ])("rejects an invalid %s date", (_name, mutate) => {
    const dto = toProcessedFlowIssueDto(completeIssue());

    expect(() =>
      fromProcessedFlowIssueDto(mutate(dto), TEST_WORKFLOW),
    ).toThrow();
  });

  it("rejects an invalid domain date during serialization", () => {
    const issue = completeIssue();
    issue.created = new Date("not-a-date");

    expect(() => toProcessedFlowIssueDto(issue)).toThrow(
      /Invalid created date/,
    );
  });

  it("rejects a workflow with duplicate stage keys during deserialization", () => {
    const dto = toProcessedFlowIssueDto(completeIssue());
    const workflow = {
      ...TEST_WORKFLOW,
      stages: [...TEST_WORKFLOW.stages, { ...stage("done") }],
    };

    expect(() => fromProcessedFlowIssueDto(dto, workflow)).toThrow(
      /Duplicate workflow stage key/,
    );
  });

  it("contains no raw Jira issue, changelog, or repeated workflow stage objects", () => {
    const dto = toProcessedFlowIssueDto(completeIssue());
    const json = JSON.stringify(dto);

    expect(dto.currentStageKey).toBe("done");
    expect(dto.flowHistory.map(({ stageKey }) => stageKey)).toEqual([
      "backlog",
      "dev",
      "done",
    ]);
    expect(json).not.toContain("changelog");
    expect(json).not.toContain("emailAddress");
    expect(json).not.toContain("jiraStatuses");
  });

  it("rejects unexpected wire fields rather than silently accepting raw data", () => {
    const dto = {
      ...toProcessedFlowIssueDto(completeIssue()),
      changelog: { histories: [] },
    };

    expect(() => fromProcessedFlowIssueDto(dto, TEST_WORKFLOW)).toThrow();
  });
});
