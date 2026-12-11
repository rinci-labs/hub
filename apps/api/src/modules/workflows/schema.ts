import { z } from "zod";

const ScheduleSchema = z
  .object({
    cron: z
      .string()
      .trim()
      .refine((value) => [5, 6].includes(value.split(/\s+/).length), "cron needs 5 or 6 fields"),
    timezone: z
      .string()
      .max(64)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }, "Unknown IANA timezone")
      .optional(),
    input: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const StepStateSchema = z.object({
  status: z.enum(["pending", "running", "succeeded", "failed", "skipped"]),
  output: z.unknown().optional(),
  error: z.string().optional(),
  attempts: z.number().optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  durationMs: z.number().optional(),
});

const WorkflowSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  definition: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  schedule: ScheduleSchema.nullable(),
  version: z.number(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const RunSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  workflowVersion: z.number(),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  trigger: z.string(),
  input: z.record(z.string(), z.unknown()),
  steps: z.record(z.string(), StepStateSchema),
  output: z.unknown().nullable(),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
});

const NameSchema = z.string().trim().min(1).max(100);

export const WorkflowModel = {
  workflow: WorkflowSchema,
  run: RunSchema,
  listResponse: z.object({ workflows: z.array(WorkflowSchema) }),
  runsResponse: z.object({ runs: z.array(RunSchema) }),
  createBody: z.object({
    name: NameSchema,
    description: z.string().max(2000).optional(),
    definition: z.record(z.string(), z.unknown()).describe("See docs/workflows.md for the step types"),
    enabled: z.boolean().default(true),
    schedule: ScheduleSchema.nullable().optional(),
  }),
  updateBody: z.object({
    name: NameSchema.optional(),
    description: z.string().max(2000).nullable().optional(),
    definition: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
    schedule: ScheduleSchema.nullable().optional(),
  }),
  validateBody: z.object({ definition: z.record(z.string(), z.unknown()) }),
  validateResponse: z.object({ ok: z.boolean(), errors: z.array(z.string()), order: z.array(z.string()) }),
  runBody: z.object({
    input: z.record(z.string(), z.unknown()).default({}),
    /** Wait up to this many ms for the run to finish before answering. */
    waitMs: z.number().int().min(0).max(120_000).default(0),
  }),
  runsQuery: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
  idParams: z.object({ id: z.string().uuid() }),
  runParams: z.object({ runId: z.string().uuid() }),
  deletedResponse: z.object({ deleted: z.literal(true) }),
  cancelledResponse: z.object({ cancelled: z.boolean() }),
};

export type WorkflowModel = {
  workflow: z.infer<typeof WorkflowSchema>;
  run: z.infer<typeof RunSchema>;
  createBody: z.infer<typeof WorkflowModel.createBody>;
  updateBody: z.infer<typeof WorkflowModel.updateBody>;
  runBody: z.infer<typeof WorkflowModel.runBody>;
};
