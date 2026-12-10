import { z } from "zod";
import type { ProcessedFlowIssueDto } from "./processed-flow-issue.dto";

const nonBlank = z.string().refine((value) => value.trim().length > 0);

export const jiraPageCursorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("server-offset"),
    startAt: z.number().int().safe().nonnegative(),
  }),
  z.object({ kind: z.literal("cloud-token"), nextPageToken: nonBlank }),
]);

const jiraUrl = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value));
const jiraConfigSchema = z.discriminatedUnion("instanceType", [
  z.object({
    instanceType: z.literal("server"),
    baseUrl: jiraUrl,
    bearerToken: nonBlank,
  }),
  z.object({
    instanceType: z.literal("cloud"),
    baseUrl: jiraUrl,
    basicAuth: z.object({ email: nonBlank, apiToken: nonBlank }),
  }),
]);

const workflowSchema = z
  .object({
    key: nonBlank,
    name: z.string(),
    stages: z
      .array(
        z.object({
          key: nonBlank,
          name: z.string(),
          jiraStatuses: z.array(z.string()),
          stageType: z.enum(["new", "ready", "in-progress", "done"]),
          isAddedToSprint: z.boolean().optional(),
          isCycleStart: z.boolean().optional(),
          isCycleEnd: z.boolean().optional(),
          color: z.string().optional(),
        }),
      )
      .nonempty(),
  })
  .refine(
    ({ stages }) =>
      new Set(stages.map(({ key }) => key)).size === stages.length,
  );

export const processedBoardPageRequestSchema = z
  .object({
    boardId: z.string().regex(/^\d+$/),
    periodDays: z.number().int().min(1).max(365),
    workflow: workflowSchema,
    cursor: jiraPageCursorSchema.optional(),
    config: jiraConfigSchema,
  })
  .refine(
    ({ config, cursor }) =>
      !cursor ||
      cursor.kind ===
        (config.instanceType === "cloud" ? "cloud-token" : "server-offset"),
    { path: ["cursor"] },
  );

export interface ProcessedBoardPageDto {
  issues: ProcessedFlowIssueDto[];
  nextCursor?: z.infer<typeof jiraPageCursorSchema>;
  reportedTotal?: number;
}
