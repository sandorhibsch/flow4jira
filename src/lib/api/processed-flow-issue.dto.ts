import { z } from "zod";
import type { ProcessedFlowIssue } from "@/lib/flow/flow-types";
import type {
  WorkflowDefinition,
  WorkflowStage,
} from "@/lib/jira/workflow-config";

const isoDateSchema = z.string().datetime({ offset: true });

const processedFlowHistoryEntryDtoSchema = z
  .object({
    stageKey: z.string().min(1),
    enteredAt: isoDateSchema,
    jiraStatus: z.string(),
    isActualCycleStart: z.boolean().optional(),
  })
  .strict();

const processedFlowIssueDtoSchema = z
  .object({
    key: z.string().min(1),
    summary: z.string(),
    issueType: z.string(),
    created: isoDateSchema,
    done: isoDateSchema.optional(),
    currentStageKey: z.string().min(1),
    currentStatus: z.string(),
    flowHistory: z.array(processedFlowHistoryEntryDtoSchema),
    url: z.string().url().optional(),
    leadTimeDays: z.number().finite().nonnegative(),
    // Preserve the calculated value even when Done predates cycle start.
    cycleTimeDays: z.number().finite(),
    ageDays: z.number().finite().nonnegative(),
  })
  .strict();

export type ProcessedFlowIssueDto = z.infer<typeof processedFlowIssueDtoSchema>;

export function toProcessedFlowIssueDto(
  issue: ProcessedFlowIssue,
): ProcessedFlowIssueDto {
  return processedFlowIssueDtoSchema.parse({
    key: issue.key,
    summary: issue.summary,
    issueType: issue.issueType,
    created: toIsoDate(issue.created, "created"),
    ...(issue.done ? { done: toIsoDate(issue.done, "done") } : {}),
    currentStageKey: issue.currentStage.key,
    currentStatus: issue.currentStatus,
    flowHistory: issue.flowHistory.map((entry) => ({
      stageKey: entry.stage.key,
      enteredAt: toIsoDate(entry.enteredAt, "flowHistory.enteredAt"),
      jiraStatus: entry.jiraStatus,
      ...(entry.isActualCycleStart === undefined
        ? {}
        : { isActualCycleStart: entry.isActualCycleStart }),
    })),
    ...(issue.url ? { url: issue.url } : {}),
    leadTimeDays: issue.leadTimeDays,
    cycleTimeDays: issue.cycleTimeDays,
    ageDays: issue.ageDays,
  });
}

export function fromProcessedFlowIssueDto(
  input: unknown,
  workflow: WorkflowDefinition,
): ProcessedFlowIssue {
  const dto = processedFlowIssueDtoSchema.parse(input);
  const stages = indexWorkflowStages(workflow);

  return {
    key: dto.key,
    summary: dto.summary,
    issueType: dto.issueType,
    created: new Date(dto.created),
    ...(dto.done ? { done: new Date(dto.done) } : {}),
    currentStage: resolveStage(stages, dto.currentStageKey),
    currentStatus: dto.currentStatus,
    flowHistory: dto.flowHistory.map((entry) => ({
      stage: resolveStage(stages, entry.stageKey),
      enteredAt: new Date(entry.enteredAt),
      jiraStatus: entry.jiraStatus,
      ...(entry.isActualCycleStart === undefined
        ? {}
        : { isActualCycleStart: entry.isActualCycleStart }),
    })),
    ...(dto.url ? { url: dto.url } : {}),
    leadTimeDays: dto.leadTimeDays,
    cycleTimeDays: dto.cycleTimeDays,
    ageDays: dto.ageDays,
  };
}

function toIsoDate(value: Date, field: string): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new Error(`Invalid ${field} date`);
  }
  return value.toISOString();
}

function indexWorkflowStages(
  workflow: WorkflowDefinition,
): Map<string, WorkflowStage> {
  const stages = new Map<string, WorkflowStage>();
  for (const stage of workflow.stages) {
    if (stages.has(stage.key)) {
      throw new Error(`Duplicate workflow stage key: ${stage.key}`);
    }
    stages.set(stage.key, stage);
  }
  return stages;
}

function resolveStage(
  stages: Map<string, WorkflowStage>,
  key: string,
): WorkflowStage {
  const stage = stages.get(key);
  if (!stage) throw new Error(`Unknown workflow stage key: ${key}`);
  return stage;
}
