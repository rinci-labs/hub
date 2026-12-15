import { z } from "zod";
import { ChatMessageSchema } from "../ai/schema";
import { TemplateError, assertPath, referencedStep, templatePaths } from "./template";

export const MAX_STEPS = 50;

const StepIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/, "Step ids use lowercase letters, digits and '_' and start with a letter");

const StepBase = {
  id: StepIdSchema,
  name: z.string().max(200).optional(),
  /** Steps that must finish first. Skipped needs are fine; failed needs skip this step. */
  needs: z.array(StepIdSchema).max(20).optional(),
  /** Template; the step is skipped when it renders falsy. */
  when: z.string().max(1000).optional(),
  retries: z.number().int().min(0).max(5).default(0),
  timeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
  /** Let the run succeed (and dependents run) even if this step fails. */
  continueOnError: z.boolean().default(false),
};

const LlmStep = z
  .object({
    ...StepBase,
    type: z.literal("llm"),
    model: z.string().min(1).max(256).optional(),
    fallbackModels: z.array(z.string().min(1).max(256)).max(5).optional(),
    prompt: z.string().max(1_000_000).optional(),
    messages: z.array(ChatMessageSchema).max(200).optional(),
    system: z.string().max(1_000_000).optional(),
    maxTokens: z.number().int().min(1).max(200_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    json: z.boolean().optional(),
  })
  .strict()
  .refine((step) => Boolean(step.prompt) || Boolean(step.messages?.length), {
    message: "llm steps need `prompt` or `messages`",
  });

const HttpStep = z
  .object({
    ...StepBase,
    type: z.literal("http"),
    url: z.string().min(1).max(4096),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
    headers: z.record(z.string().min(1).max(200), z.string().max(8192)).optional(),
    body: z.unknown().optional(),
  })
  .strict();

const EmailStep = z
  .object({
    ...StepBase,
    type: z.literal("email"),
    from: z.string().min(1).max(320).optional(),
    to: z.string().min(1).max(4096),
    subject: z.string().min(1).max(998).optional(),
    text: z.string().max(500_000).optional(),
    html: z.string().max(500_000).optional(),
    /** An email template id or slug, instead of subject, text and html. */
    template: z.string().min(1).max(128).optional(),
    /** Values for the template; `{{ input... }}` and `{{ steps... }}` are resolved first. */
    variables: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((step, ctx) => {
    if (step.template !== undefined) {
      if (step.subject !== undefined || step.text !== undefined || step.html !== undefined) {
        ctx.addIssue({ code: "custom", message: "email steps take `template` or `subject` with `text`/`html`, not both" });
      }
      return;
    }
    if (step.variables !== undefined) ctx.addIssue({ code: "custom", message: "`variables` needs `template`" });
    if (!step.subject) ctx.addIssue({ code: "custom", message: "email steps need `subject` (or `template`)" });
    if (!step.text && !step.html) ctx.addIssue({ code: "custom", message: "email steps need `text` or `html`" });
  });

const TransformStep = z
  .object({
    ...StepBase,
    type: z.literal("transform"),
    value: z.unknown(),
  })
  .strict();

export const WorkflowStepSchema = z.discriminatedUnion("type", [LlmStep, HttpStep, EmailStep, TransformStep]);

export const WorkflowDefinitionSchema = z
  .object({
    steps: z.array(WorkflowStepSchema).min(1).max(MAX_STEPS),
    /** Template for the run's output; defaults to every step's output by id. */
    output: z.unknown().optional(),
  })
  .strict();

export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/** Fields of a step that are configuration, not templated input. */
export const STEP_CONTROL_FIELDS = new Set(["id", "name", "type", "needs", "when", "retries", "timeoutMs", "continueOnError"]);

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  /** Steps in an order that respects `needs` (when ok). */
  order: string[];
  definition?: WorkflowDefinition;
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "definition"}: ${issue.message}`);
}

/**
 * Parse and check a definition: shape, unique ids, known `needs`, no cycles,
 * and every `{{ steps.x }}` reference points at a step this one depends on
 * (directly or transitively), so it is guaranteed to have finished.
 */
export function validateDefinition(raw: unknown): ValidationResult {
  const parsed = WorkflowDefinitionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: formatZodIssues(parsed.error), order: [] };
  const definition = parsed.data;
  const errors: string[] = [];
  const byId = new Map<string, WorkflowStep>();

  for (const step of definition.steps) {
    if (byId.has(step.id)) errors.push(`Duplicate step id "${step.id}"`);
    byId.set(step.id, step);
  }
  for (const step of definition.steps) {
    for (const need of step.needs ?? []) {
      if (!byId.has(need)) errors.push(`Step "${step.id}" needs unknown step "${need}"`);
      if (need === step.id) errors.push(`Step "${step.id}" needs itself`);
    }
  }
  if (errors.length) return { ok: false, errors, order: [] };

  // Kahn's algorithm: topological order, or a cycle.
  const indegree = new Map(definition.steps.map((step) => [step.id, step.needs?.length ?? 0]));
  const dependents = new Map<string, string[]>();
  for (const step of definition.steps) {
    for (const need of step.needs ?? []) dependents.set(need, [...(dependents.get(need) ?? []), step.id]);
  }
  const queue = definition.steps.filter((step) => !step.needs?.length).map((step) => step.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift() as string;
    order.push(id);
    for (const next of dependents.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  if (order.length !== definition.steps.length) {
    const stuck = definition.steps.filter((step) => !order.includes(step.id)).map((step) => step.id);
    return { ok: false, errors: [`Steps form a cycle: ${stuck.join(", ")}`], order: [] };
  }

  // Ancestors per step, in topological order.
  const ancestors = new Map<string, Set<string>>();
  for (const id of order) {
    const set = new Set<string>();
    for (const need of byId.get(id)?.needs ?? []) {
      set.add(need);
      for (const inherited of ancestors.get(need) ?? []) set.add(inherited);
    }
    ancestors.set(id, set);
  }

  const checkPaths = (owner: string, value: unknown, allowed: Set<string> | null) => {
    for (const path of templatePaths(value)) {
      try {
        assertPath(path);
      } catch (error) {
        errors.push(`${owner}: ${error instanceof TemplateError ? error.message : String(error)}`);
        continue;
      }
      const target = referencedStep(path);
      if (!target) continue;
      if (!byId.has(target)) errors.push(`${owner}: "{{ ${path} }}" reads unknown step "${target}"`);
      else if (allowed && !allowed.has(target)) {
        errors.push(`${owner}: "{{ ${path} }}" reads step "${target}", which is not in its needs`);
      }
    }
  };

  for (const step of definition.steps) {
    const templated = Object.fromEntries(
      Object.entries(step).filter(([key]) => !STEP_CONTROL_FIELDS.has(key) || key === "when"),
    );
    checkPaths(`Step "${step.id}"`, templated, ancestors.get(step.id) ?? new Set());
  }
  if (definition.output !== undefined) checkPaths("output", definition.output, null);

  return errors.length ? { ok: false, errors, order: [] } : { ok: true, errors: [], order, definition };
}
