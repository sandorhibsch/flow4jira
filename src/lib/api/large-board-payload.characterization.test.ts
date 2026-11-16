import { processJiraIssue } from "@/lib/flow/processor";
import { createLargeJiraBoardFixture } from "@/lib/testutils/create-large-jira-board";
import { TEST_WORKFLOW } from "@/lib/testutils/create-mocks";
import { toProcessedFlowIssueDto } from "./processed-flow-issue.dto";

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

describe("large board payload characterization", () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it.each([100, 1_000, 2_000])(
    "keeps all %i issues while showing the cost of raw expanded changelogs",
    (issueCount) => {
      const rawIssues = createLargeJiraBoardFixture(issueCount);
      const processedIssues = rawIssues.map((issue) =>
        processJiraIssue(TEST_WORKFLOW, issue, issue.changelog),
      );

      const rawResponseBytes = jsonBytes({
        success: true,
        data: { issues: rawIssues },
      });
      const processedSaveBytes = jsonBytes({ processedIssues });
      const compactTransportBytes = jsonBytes({
        issues: processedIssues.map(toProcessedFlowIssueDto),
      });

      expect(processedIssues).toHaveLength(issueCount);
      expect(new Set(processedIssues.map(({ key }) => key)).size).toBe(
        issueCount,
      );
      expect(rawResponseBytes).toBeGreaterThan(processedSaveBytes * 2);
      expect(rawResponseBytes / issueCount).toBeGreaterThan(5_000);
      expect(processedSaveBytes / issueCount).toBeLessThan(1_500);
      expect(compactTransportBytes).toBeLessThan(processedSaveBytes);
      expect(compactTransportBytes / issueCount).toBeLessThan(850);
    },
  );
});
