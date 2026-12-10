import { describe, expect, it } from "bun:test";

import { validateDefinition } from "../src/modules/workflows/definition";
import {
  RetryableStepError,
  executeRun,
  type RunRecord,
  type RunStore,
  type StepExecutors,
} from "../src/modules/workflows/engine";
import { isTruthy, render, TemplateError } from "../src/modules/workflows/template";
import type { RunStatus, StepState } from "../src/modules/workflows/types";

describe("templates", () => {
  const scope = {
    input: { name: "Ada", tags: ["a", "b"], nested: { n: 3 } },
    steps: { fetch: { status: "succeeded", output: { body: { items: [{ id: 7 }] } } } },
    run: { id: "run-1" },
  };

  it("returns raw values for whole expressions and interpolates otherwise", () => {
    expect(render("{{ input.nested }}", scope)).toEqual({ n: 3 });
    expect(render("{{steps.fetch.output.body.items[0].id}}", scope)).toBe(7);
    expect(render("Hi {{ input.name }} {{ input.tags }}", scope)).toBe('Hi Ada ["a","b"]');
    expect(render("{{ input.missing.deep }}", scope)).toBeNull();
    expect(render({ a: ["{{ run.id }}"], b: 1 }, scope)).toEqual({ a: ["run-1"], b: 1 });
  });

  it("rejects code and unknown roots", () => {
    expect(() => render("{{ process.env.SECRET }}", scope)).toThrow(TemplateError);
    expect(() => render("{{ input.name + 1 }}", scope)).toThrow(TemplateError);
    expect(() => render("{{ input.constructor }}", scope)).not.toThrow();
    expect(render("{{ input.constructor }}", scope)).toBeNull();
  });

  it("treats common falsy strings as false", () => {
    for (const value of ["", "false", "0", "null", "no", false, 0, null, undefined]) expect(isTruthy(value)).toBe(false);
    for (const value of ["yes", "true", 1, {}, "x"]) expect(isTruthy(value)).toBe(true);
  });
});

describe("definition validation", () => {
  const llm = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "llm", prompt: "hi", ...extra });

  it("accepts a DAG and orders it", () => {
    const result = validateDefinition({
      steps: [
        llm("summarize", { needs: ["fetch"], prompt: "Summarize {{ steps.fetch.output.body }}" }),
        { id: "fetch", type: "http", url: "https://example.com/{{ input.id }}", method: "GET" },
        { id: "notify", type: "email", to: "{{ input.to }}", subject: "s", text: "{{ steps.summarize.output.text }}", needs: ["summarize"] },
      ],
      output: "{{ steps.summarize.output.text }}",
    });
    expect(result.errors).toEqual([]);
    expect(result.order).toEqual(["fetch", "summarize", "notify"]);
  });

  it("reports duplicate ids, unknown needs, cycles and unsafe references", () => {
    expect(validateDefinition({ steps: [llm("a"), llm("a")] }).errors[0]).toContain("Duplicate");
    expect(validateDefinition({ steps: [llm("a", { needs: ["zz"] })] }).errors[0]).toContain("unknown step");
    expect(
      validateDefinition({ steps: [llm("a", { needs: ["b"] }), llm("b", { needs: ["a"] })] }).errors[0],
    ).toContain("cycle");
    expect(
      validateDefinition({ steps: [llm("a"), llm("b", { prompt: "{{ steps.a.output.text }}" })] }).errors[0],
    ).toContain("not in its needs");
    expect(validateDefinition({ steps: [llm("a", { prompt: "{{ secrets.key }}" })] }).errors[0]).toContain("must start with");
    expect(validateDefinition({ steps: [{ id: "a", type: "shell", cmd: "rm -rf /" }] }).ok).toBe(false);
    expect(validateDefinition({ steps: [{ id: "a", type: "llm" }] }).ok).toBe(false);
    expect(validateDefinition({ steps: [] }).ok).toBe(false);
  });
});

function memoryStore(definition: unknown, input: Record<string, unknown> = {}, steps: Record<string, StepState> = {}) {
  const run: RunRecord & { output?: unknown; error?: string | null } = {
    id: "run-1",
    workflowId: "wf-1",
    tenantId: "tenant-1",
    trigger: "api",
    status: "queued",
    definition,
    input,
    steps: { ...steps },
    startedAt: null,
  };
  const store: RunStore = {
    load: async () => ({ ...run, steps: { ...run.steps } }),
    markRunning: async () => {
      run.status = "running";
      run.startedAt ??= new Date();
      return run.startedAt;
    },
    saveStep: async (_id, stepId, state) => {
      run.steps[stepId] = state;
    },
    status: async () => run.status,
    finish: async (_id, status: RunStatus, output, error) => {
      if (run.status === "cancelled" && status !== "cancelled") return;
      run.status = status;
      run.output = output;
      run.error = error;
    },
  };
  return { run, store };
}

function executors(overrides: Partial<StepExecutors> = {}): StepExecutors {
  return {
    llm: async (_step, config) => ({ text: `echo:${String(config.prompt)}` }),
    http: async (_step, config) => ({ status: 200, body: { url: config.url } }),
    email: async () => ({ queued: true }),
    transform: async (_step, config) => config.value,
    ...overrides,
  };
}

describe("workflow engine", () => {
  it("runs steps in dependency order, passes outputs and renders the run output", async () => {
    const order: string[] = [];
    const { run, store } = memoryStore(
      {
        steps: [
          { id: "a", type: "transform", value: { n: "{{ input.n }}" } },
          { id: "b", type: "llm", prompt: "n={{ steps.a.output.n }}", needs: ["a"] },
          { id: "c", type: "http", url: "https://x.test/{{ input.n }}", needs: ["a"] },
          { id: "d", type: "transform", value: ["{{ steps.b.output.text }}", "{{ steps.c.output.body.url }}"], needs: ["b", "c"] },
        ],
        output: { final: "{{ steps.d.output }}" },
      },
      { n: 5 },
    );
    const status = await executeRun("run-1", {
      store,
      maxRunMs: 10_000,
      executors: executors({
        transform: async (step, config) => {
          order.push(step.id);
          return config.value;
        },
      }),
    });
    expect(status).toBe("succeeded");
    expect(order).toEqual(["a", "d"]);
    expect(run.output).toEqual({ final: ["echo:n=5", "https://x.test/5"] });
  });

  it("retries retryable failures, then skips dependents of a failed step", async () => {
    let attempts = 0;
    const { run, store } = memoryStore({
      steps: [
        { id: "flaky", type: "http", url: "https://x.test", retries: 1 },
        { id: "broken", type: "http", url: "https://y.test", retries: 3 },
        { id: "after", type: "transform", value: 1, needs: ["broken"] },
      ],
    });
    const status = await executeRun("run-1", {
      store,
      maxRunMs: 30_000,
      executors: executors({
        http: async (_step, config) => {
          if (config.url === "https://x.test") {
            attempts++;
            if (attempts === 1) throw new RetryableStepError("503");
            return { ok: true };
          }
          throw new Error("404 not found");
        },
      }),
    });
    expect(status).toBe("failed");
    expect(run.steps.flaky).toMatchObject({ status: "succeeded", attempts: 2 });
    // Non-retryable errors are not retried even with retries left.
    expect(run.steps.broken).toMatchObject({ status: "failed", error: "404 not found" });
    expect(run.steps.after).toMatchObject({ status: "skipped" });
    expect(run.error).toContain('Step "broken" failed');
  });

  it("honours when, continueOnError and skipped dependencies", async () => {
    const { run, store } = memoryStore(
      {
        steps: [
          { id: "check", type: "transform", value: "{{ input.urgent }}" },
          { id: "page", type: "email", to: "a@b.c", subject: "s", text: "t", needs: ["check"], when: "{{ steps.check.output }}" },
          { id: "optional", type: "http", url: "https://x.test", continueOnError: true },
          { id: "done", type: "transform", value: "{{ steps.page.status }}", needs: ["page", "optional"] },
        ],
      },
      { urgent: false },
    );
    const status = await executeRun("run-1", {
      store,
      maxRunMs: 10_000,
      executors: executors({
        http: async () => {
          throw new Error("down");
        },
      }),
    });
    expect(status).toBe("succeeded");
    expect(run.steps.page?.status).toBe("skipped");
    expect(run.steps.optional?.status).toBe("failed");
    expect(run.steps.done).toMatchObject({ status: "succeeded", output: "skipped" });
  });

  it("resumes without re-running finished steps", async () => {
    const calls: string[] = [];
    const { store } = memoryStore(
      {
        steps: [
          { id: "a", type: "llm", prompt: "x" },
          { id: "b", type: "llm", prompt: "{{ steps.a.output.text }}", needs: ["a"] },
        ],
      },
      {},
      { a: { status: "succeeded", output: { text: "cached" } }, b: { status: "running" } },
    );
    await executeRun("run-1", {
      store,
      maxRunMs: 10_000,
      executors: executors({
        llm: async (step, config) => {
          calls.push(`${step.id}:${String(config.prompt)}`);
          return { text: "new" };
        },
      }),
    });
    expect(calls).toEqual(["b:cached"]);
  });

  it("stops at the run time limit and when cancelled", async () => {
    const slow = executors({
      http: (_step, _config, runtime) =>
        new Promise((_, reject) => runtime.signal.addEventListener("abort", () => reject(runtime.signal.reason))),
    });
    const timed = memoryStore({ steps: [{ id: "wait", type: "http", url: "https://x.test" }] });
    expect(await executeRun("run-1", { store: timed.store, maxRunMs: 1000, executors: slow })).toBe("failed");
    expect(timed.run.error).toContain("time limit");

    const cancelled = memoryStore({ steps: [{ id: "wait", type: "http", url: "https://x.test" }] });
    setTimeout(() => {
      cancelled.run.status = "cancelled";
    }, 100);
    expect(
      await executeRun("run-1", { store: cancelled.store, maxRunMs: 10_000, cancelPollMs: 20, executors: slow }),
    ).toBe("cancelled");
    expect(cancelled.run.steps.wait?.status).toBe("failed");
  });

  it("fails oversized step output and invalid stored definitions", async () => {
    const big = memoryStore({ steps: [{ id: "big", type: "transform", value: "x" }] });
    await executeRun("run-1", {
      store: big.store,
      maxRunMs: 10_000,
      executors: executors({ transform: async () => "x".repeat(600 * 1024) }),
    });
    expect(big.run.steps.big?.error).toContain("limit");

    const invalid = memoryStore({ steps: [{ id: "x", type: "nope" }] });
    expect(await executeRun("run-1", { store: invalid.store, maxRunMs: 1000, executors: executors() })).toBe("failed");
    expect(invalid.run.error).toContain("Invalid workflow definition");
  });
});
