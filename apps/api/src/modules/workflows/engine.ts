import { AppError } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { ProviderError } from "../ai/types";
import { STEP_CONTROL_FIELDS, validateDefinition, type WorkflowStep } from "./definition";
import { isTruthy, render, type TemplateScope } from "./template";
import type { RunStatus, StepState } from "./types";

/** Steps started at once when many are ready. */
const MAX_PARALLEL_STEPS = 8;
/** Largest step output kept (serialized). */
export const MAX_STEP_OUTPUT_BYTES = 512 * 1024;

export interface RunRecord {
  id: string;
  workflowId: string;
  tenantId: string;
  trigger: string;
  status: RunStatus;
  definition: unknown;
  input: Record<string, unknown>;
  steps: Record<string, StepState>;
  startedAt: Date | null;
}

/** Persistence the engine needs; the worker uses Postgres, tests use memory. */
export interface RunStore {
  load(runId: string): Promise<RunRecord | null>;
  /** Set status running; returns the first start time (kept across resumes). */
  markRunning(runId: string): Promise<Date>;
  saveStep(runId: string, stepId: string, state: StepState): Promise<void>;
  status(runId: string): Promise<RunStatus | null>;
  finish(runId: string, status: RunStatus, output: unknown, error: string | null): Promise<void>;
}

export interface StepRuntime {
  run: { id: string; workflowId: string; tenantId: string; trigger: string };
  signal: AbortSignal;
  attempt: number;
}

/** Runs one step type with its already-rendered configuration. */
export type StepExecutor = (step: WorkflowStep, config: Record<string, unknown>, runtime: StepRuntime) => Promise<unknown>;

export type StepExecutors = Record<WorkflowStep["type"], StepExecutor>;

/** A step failure that a later attempt may not hit (network, 5xx, rate limit). */
export class RetryableStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableStepError";
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof RetryableStepError) return true;
  if (error instanceof ProviderError) return error.retryable;
  if (error instanceof AppError) return error.statusCode === 429 || error.statusCode === 503;
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "Step timed out";
    return error.message;
  }
  return String(error);
}

const TERMINAL = new Set<StepState["status"]>(["succeeded", "failed", "skipped"]);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function capOutput(output: unknown): unknown {
  if (output === undefined) return null;
  const size = Buffer.byteLength(JSON.stringify(output) ?? "null");
  if (size > MAX_STEP_OUTPUT_BYTES) {
    throw new Error(`Step output is ${size} bytes; the limit is ${MAX_STEP_OUTPUT_BYTES}`);
  }
  return output;
}

export interface ExecuteOptions {
  store: RunStore;
  executors: StepExecutors;
  maxRunMs: number;
  /** How often (ms) to re-check for cancellation while steps run. */
  cancelPollMs?: number;
  /** Called once the run reaches a final status. */
  onFinished?: (run: RunRecord, status: RunStatus, durationMs: number) => Promise<void>;
}

/**
 * Execute (or resume) a workflow run. Steps whose `needs` are all finished run
 * in parallel; finished steps from an earlier attempt are not re-run. Step
 * failures are recorded on the run, not thrown: only infrastructure errors
 * (database down) escape, so the queue retries the whole job.
 */
export async function executeRun(runId: string, options: ExecuteOptions): Promise<RunStatus> {
  const { store, executors } = options;
  const run = await store.load(runId);
  if (!run) {
    logger.warn({ runId }, "Workflow run not found");
    return "failed";
  }
  if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled") return run.status;

  const validation = validateDefinition(run.definition);
  if (!validation.ok || !validation.definition) {
    const error = `Invalid workflow definition: ${validation.errors.join("; ")}`;
    await store.finish(runId, "failed", null, error);
    return "failed";
  }
  const definition = validation.definition;
  const steps = new Map(definition.steps.map((step) => [step.id, step]));
  const states: Record<string, StepState> = { ...run.steps };
  // A step left "running" by a crashed worker runs again.
  for (const [id, state] of Object.entries(states)) if (!TERMINAL.has(state.status)) delete states[id];

  // Keeps the first start time on resume, so the time limit covers every attempt.
  const startedAt = await store.markRunning(runId);
  const deadline = startedAt.getTime() + options.maxRunMs;
  const controller = new AbortController();
  const runSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]);
  let cancelled = false;
  const poll = setInterval(async () => {
    try {
      if ((await store.status(runId)) === "cancelled") {
        cancelled = true;
        controller.abort();
      }
    } catch {
      // keep running; the next poll may succeed
    }
  }, options.cancelPollMs ?? 2000);

  const scope = (): TemplateScope => ({
    input: run.input,
    steps: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [id, { status: state.status, output: state.output ?? null, error: state.error ?? null }]),
    ),
    run: { id: run.id, workflowId: run.workflowId, trigger: run.trigger },
  });

  const save = async (id: string, state: StepState) => {
    states[id] = state;
    await store.saveStep(runId, id, state);
  };

  const runStep = async (step: WorkflowStep) => {
    const blocked = (step.needs ?? []).find((need) => {
      const state = states[need];
      return state?.status === "failed" && !steps.get(need)?.continueOnError;
    });
    if (blocked) {
      await save(step.id, { status: "skipped", error: `Dependency "${blocked}" failed` });
      return;
    }
    const begin = new Date();
    if (step.when !== undefined) {
      let condition: unknown;
      try {
        condition = render(step.when, scope());
      } catch (error) {
        await save(step.id, { status: "failed", error: errorText(error), startedAt: begin.toISOString(), finishedAt: new Date().toISOString() });
        return;
      }
      if (!isTruthy(condition)) {
        await save(step.id, { status: "skipped", startedAt: begin.toISOString(), finishedAt: begin.toISOString() });
        return;
      }
    }

    await save(step.id, { status: "running", startedAt: begin.toISOString(), attempts: 0 });
    const maxAttempts = step.retries + 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (runSignal.aborted) {
        lastError = new Error(cancelled ? "Run cancelled" : "Run exceeded its time limit");
        break;
      }
      const signal = AbortSignal.any([runSignal, AbortSignal.timeout(step.timeoutMs)]);
      try {
        const config = render(
          Object.fromEntries(Object.entries(step).filter(([key]) => !STEP_CONTROL_FIELDS.has(key))),
          scope(),
        ) as Record<string, unknown>;
        const output = capOutput(
          await executors[step.type](step, config, {
            run: { id: run.id, workflowId: run.workflowId, tenantId: run.tenantId, trigger: run.trigger },
            signal,
            attempt,
          }),
        );
        const end = new Date();
        await save(step.id, {
          status: "succeeded",
          output,
          attempts: attempt,
          startedAt: begin.toISOString(),
          finishedAt: end.toISOString(),
          durationMs: end.getTime() - begin.getTime(),
        });
        logger.info({ runId, stepId: step.id, type: step.type, attempt }, "Workflow step succeeded");
        return;
      } catch (error) {
        lastError = runSignal.aborted
          ? new Error(cancelled ? "Run cancelled" : `Run exceeded its time limit of ${options.maxRunMs}ms`)
          : error;
        const retry = attempt < maxAttempts && isRetryable(error) && !runSignal.aborted;
        logger.warn({ runId, stepId: step.id, attempt, err: error, willRetry: retry }, "Workflow step failed");
        if (!retry) break;
        await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)), runSignal);
      }
    }
    const end = new Date();
    await save(step.id, {
      status: "failed",
      error: cancelled ? "Run cancelled" : errorText(lastError),
      attempts: maxAttempts,
      startedAt: begin.toISOString(),
      finishedAt: end.toISOString(),
      durationMs: end.getTime() - begin.getTime(),
    });
  };

  try {
    while (!runSignal.aborted) {
      const ready = definition.steps.filter(
        (step) => !states[step.id] && (step.needs ?? []).every((need) => TERMINAL.has(states[need]?.status as StepState["status"])),
      );
      if (ready.length === 0) break;
      for (let index = 0; index < ready.length; index += MAX_PARALLEL_STEPS) {
        await Promise.all(ready.slice(index, index + MAX_PARALLEL_STEPS).map(runStep));
      }
    }
  } finally {
    clearInterval(poll);
  }

  let status: RunStatus;
  let error: string | null = null;
  let output: unknown = null;
  if (cancelled || (await store.status(runId)) === "cancelled") {
    status = "cancelled";
    error = "Run cancelled";
  } else if (runSignal.aborted && definition.steps.some((step) => !TERMINAL.has(states[step.id]?.status as StepState["status"]))) {
    status = "failed";
    error = `Run exceeded its time limit of ${options.maxRunMs}ms`;
  } else {
    const failed = definition.steps.find((step) => states[step.id]?.status === "failed" && !step.continueOnError);
    status = failed ? "failed" : "succeeded";
    error = failed ? `Step "${failed.id}" failed: ${states[failed.id]?.error ?? "unknown error"}` : null;
    try {
      output =
        definition.output !== undefined
          ? render(definition.output, scope())
          : Object.fromEntries(Object.entries(states).map(([id, state]) => [id, state.output ?? null]));
    } catch (renderError) {
      status = "failed";
      error = `Output: ${errorText(renderError)}`;
    }
  }

  await store.finish(runId, status, output, error);
  logger.info({ runId, status, durationMs: Date.now() - startedAt.getTime() }, "Workflow run finished");
  await options.onFinished?.(run, status, Date.now() - startedAt.getTime());
  return status;
}
