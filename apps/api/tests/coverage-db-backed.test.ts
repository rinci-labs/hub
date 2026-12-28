/**
 * Code that talks to Postgres, run against drizzle with a fake postgres-js
 * client: queries are captured (SQL text and parameters) and answered with
 * canned rows. Nothing connects to a database.
 */
import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { Elysia } from "elysia";

import * as realDbClient from "../src/db/client";
import * as dbSchema from "../src/db/schema";

type Database = NonNullable<ReturnType<typeof realDbClient.getDatabase>>;
type Captured = { query: string; params: unknown[] };

// Delegate to the real module unless a test installs a fake database, so
// other test files in the same process see the usual behaviour.
const realClient = { ...realDbClient };
let fakeDb: Database | null | undefined;
mock.module("../src/db/client", () => ({
  ...realClient,
  getDatabase: () => (fakeDb === undefined ? realClient.getDatabase() : fakeDb),
}));

const { resetEnvForTests } = await import("../src/config/env");
const { runWithContext } = await import("../src/libs/context");
const { logger } = await import("../src/libs/logger");
const { useRedisClientForTests } = await import("../src/libs/redis");
const { getAuth, useAuthForTests } = await import("../src/libs/auth");
const { AuthRepository } = await import("../src/modules/auth/repository");
const { AuthManager } = await import("../src/modules/auth/service");
const { EmailService } = await import("../src/modules/email/service");
const { UsageMeter, costMicros } = await import("../src/modules/usage/meter");
const { usageController } = await import("../src/modules/usage/controller");
const { AiStats, aiBucketFor } = await import("../src/modules/usage/ai-stats");
const { resetTenantEventsForTests } = await import("../src/libs/events");
const { WorkflowRepository, postgresRunStore } = await import("../src/modules/workflows/repository");
const { createFakePubSub, until } = await import("./support/fake-pubsub");

let captured: Captured[] = [];
let respond: (query: string, params: unknown[]) => unknown[][] = () => [];

function installFakeDb() {
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe(query: string, params: unknown[] = []) {
      captured.push({ query, params });
      let rows: unknown[][];
      try {
        rows = respond(query, params);
      } catch (error) {
        const failed = Promise.reject(error);
        return Object.assign(failed, { values: () => failed });
      }
      return Object.assign(Promise.resolve(rows), { values: () => Promise.resolve(rows) });
    },
  };
  fakeDb = drizzle({ client: client as never, schema: dbSchema }) as unknown as Database;
}

/** Column -> parameter value of a captured `insert ... values (...)`. */
function insertedValues(entry: Captured): Record<string, unknown> {
  const match = entry.query.match(/insert into "[^"]+" \(([^)]*)\) values \((.*)\)/s);
  if (!match) throw new Error(`not an insert: ${entry.query}`);
  const columns = match[1]!.split(",").map((column) => column.trim().replace(/"/g, ""));
  const values = match[2]!.split(",").map((value) => value.trim());
  return Object.fromEntries(
    columns.map((column, index) => {
      const value = values[index]!;
      const param = value.match(/^\$(\d+)$/);
      return [column, param ? entry.params[Number(param[1]) - 1] : value];
    }),
  );
}

const savedEnv = { APP_NAME: process.env.APP_NAME, DASHBOARD_URL: process.env.DASHBOARD_URL };
const originalLogger = { error: logger.error, warn: logger.warn, info: logger.info };

beforeAll(() => {
  useRedisClientForTests(null);
  logger.error = (() => {}) as typeof logger.error;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.info = (() => {}) as typeof logger.info;
});

beforeEach(() => {
  captured = [];
  respond = () => [];
  installFakeDb();
});

afterEach(() => {
  fakeDb = undefined;
});

afterAll(() => {
  fakeDb = undefined;
  useRedisClientForTests(undefined);
  useAuthForTests(undefined);
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
  Object.assign(logger, originalLogger);
});

// ---------------------------------------------------------------- usage meter

describe("costMicros", () => {
  it("prices input and output tokens per million in micro-USD", () => {
    // $3 / MTok in, $15 / MTok out: 1000 in + 500 out = 0.003 + 0.0075 USD.
    expect(costMicros({ inputPerMTok: 3, outputPerMTok: 15 }, 1000, 500)).toBe(10_500);
    expect(costMicros({ inputPerMTok: 0, outputPerMTok: 0 }, 1000, 500)).toBe(0);
    expect(costMicros({ inputPerMTok: 3, outputPerMTok: 15 }, 0, 0)).toBe(0);
  });

  it("rounds to whole micro-dollars and returns null without pricing", () => {
    expect(costMicros({ inputPerMTok: 0.15, outputPerMTok: 0.6 }, 3, 1)).toBe(1);
    expect(costMicros(undefined, 1000, 500)).toBeNull();
  });
});

describe("UsageMeter.record", () => {
  it("fills defaults and takes tenant, user and request from the active context", async () => {
    await runWithContext({ requestId: "req-1", tenantId: "tenant-ctx", userId: "user-ctx" }, () =>
      UsageMeter.record({ kind: "service", provider: "github" }),
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]!.query).toContain('insert into "usage_records"');
    expect(insertedValues(captured[0]!)).toMatchObject({
      tenant_id: "tenant-ctx",
      kind: "service",
      provider: "github",
      model: null,
      units: 1,
      input_tokens: 0,
      output_tokens: 0,
      cost_micros: null,
      success: true,
      duration_ms: null,
      request_id: "req-1",
      ref_id: null,
      user_id: "user-ctx",
    });
  });

  it("prefers explicit values over the context and rounds the duration", async () => {
    await runWithContext({ requestId: "req-ctx", tenantId: "tenant-ctx", userId: "user-ctx" }, () =>
      UsageMeter.record({
        tenantId: "tenant-1",
        kind: "ai",
        model: "claude-x",
        units: 0,
        inputTokens: 10,
        outputTokens: 20,
        costMicros: 42,
        success: false,
        durationMs: 12.6,
        refId: "run-1",
        userId: "user-1",
        requestId: "req-1",
        metadata: { stream: true },
      }),
    );
    expect(insertedValues(captured[0]!)).toMatchObject({
      tenant_id: "tenant-1",
      kind: "ai",
      units: 0,
      input_tokens: 10,
      output_tokens: 20,
      cost_micros: 42,
      success: false,
      duration_ms: 13,
      ref_id: "run-1",
      user_id: "user-1",
      request_id: "req-1",
    });
  });

  it("never throws when the insert fails", async () => {
    respond = () => {
      throw new Error("relation does not exist");
    };
    const errors: unknown[] = [];
    logger.error = ((...args: unknown[]) => errors.push(args)) as typeof logger.error;
    try {
      await expect(UsageMeter.record({ kind: "email" })).resolves.toBeUndefined();
      expect(errors).toHaveLength(1);
    } finally {
      logger.error = (() => {}) as typeof logger.error;
    }
  });

  it("does nothing without a database", async () => {
    fakeDb = null;
    await expect(UsageMeter.record({ kind: "task" })).resolves.toBeUndefined();
    expect(captured).toEqual([]);
  });
});

describe("UsageMeter.summary", () => {
  it("returns empty results without a database", async () => {
    fakeDb = null;
    expect(await UsageMeter.summary("tenant-1", 30)).toEqual({ rows: [], daily: [] });
  });

  it("scopes both queries to the tenant and window and turns bigint cost into a number", async () => {
    respond = (query) =>
      query.includes("to_char")
        ? [["2026-12-10", "service", 4, 0]]
        : [["service", "github", null, 4, 1, 0, 0, "0"], ["ai", "tenant:main", "claude-x", 2, 0, 100, 50, "10500"]];
    const before = Date.now();
    const summary = await UsageMeter.summary("tenant-1", 7);

    expect(summary.rows).toEqual([
      { kind: "service", provider: "github", model: null, units: 4, failures: 1, inputTokens: 0, outputTokens: 0, costMicros: 0 },
      { kind: "ai", provider: "tenant:main", model: "claude-x", units: 2, failures: 0, inputTokens: 100, outputTokens: 50, costMicros: 10_500 },
    ]);
    expect(summary.daily).toEqual([{ day: "2026-12-10", kind: "service", units: 4, tokens: 0 }]);

    expect(captured).toHaveLength(2);
    for (const entry of captured) {
      expect(entry.query).toContain('"usage_records"."tenant_id" = $1');
      expect(entry.query).toContain('"usage_records"."created_at" > $2');
      expect(entry.params[0]).toBe("tenant-1");
      const since = Date.parse(String(entry.params[1]));
      expect(before - since).toBeGreaterThanOrEqual(7 * 24 * 3600_000 - 1000);
      expect(before - since).toBeLessThanOrEqual(7 * 24 * 3600_000 + 1000);
    }
    const totals = captured.find((entry) => !entry.query.includes("to_char"))!.query;
    expect(totals).toContain("filter (where");
    expect(totals).toContain('group by "usage_records"."kind", "usage_records"."provider", "usage_records"."model"');
  });
});

describe("AiStats.summary", () => {
  /** Canned rows per query, told apart by what each one selects. */
  function aiRows(query: string): unknown[][] {
    if (query.includes("percentile_cont(0.5)")) {
      return [[5, 4, 1, 1, 2, 1, "300", "120", "2500", "812.4", 640, 1490.2]];
    }
    if (query.includes("left(coalesce")) return [["overloaded", "anthropic", 1, new Date("2026-12-15T10:05:00Z")]];
    if (query.includes("to_char")) {
      return [
        ["2026-12-15T10:00:00Z", "claude-x", 3, 1, "250", "2000"],
        ["2026-12-15T11:00:00Z", "gpt-y", 2, 0, "170", "500"],
      ];
    }
    if (query.includes("max(")) {
      return [
        ["claude-x", "anthropic", 3, 1, "200", "50", "2000", "900.5", 1500, new Date("2026-12-15T10:30:00Z")],
        ["gpt-y", "openai", 2, 0, "100", "70", "500", null, null, new Date("2026-12-15T11:10:00Z")],
      ];
    }
    return [["anthropic", 3, 1, 0, "2000", "900"], ["openai", 2, 0, 1, "500", "700"]];
  }

  it("returns empty stats without a database", async () => {
    fakeDb = null;
    const stats = await AiStats.summary("tenant-1", 7, new Date("2026-12-15T12:00:00Z"));
    expect(stats).toMatchObject({ bucket: "day", models: [], series: [], errors: [], totals: { calls: 0, p95LatencyMs: null } });
    expect(stats.since).toBe("2026-12-08T12:00:00.000Z");
  });

  it("buckets by hour up to two days and by day beyond", () => {
    expect(aiBucketFor(1)).toBe("hour");
    expect(aiBucketFor(2)).toBe("hour");
    expect(aiBucketFor(3)).toBe("day");
  });

  it("runs five tenant-scoped queries over AI rows and turns bigints into numbers", async () => {
    respond = aiRows;
    const stats = await AiStats.summary("tenant-1", 1, new Date("2026-12-15T12:00:00Z"));

    expect(stats.bucket).toBe("hour");
    expect(stats.totals).toEqual({
      calls: 5,
      succeeded: 4,
      failed: 1,
      fallbacks: 1,
      streamed: 2,
      fromWorkflows: 1,
      inputTokens: 300,
      outputTokens: 120,
      costMicros: 2500,
      avgLatencyMs: 812,
      p50LatencyMs: 640,
      p95LatencyMs: 1490,
    });
    expect(stats.models[0]).toEqual({
      model: "claude-x",
      provider: "anthropic",
      calls: 3,
      failed: 1,
      inputTokens: 200,
      outputTokens: 50,
      costMicros: 2000,
      avgLatencyMs: 901,
      p95LatencyMs: 1500,
      lastUsedAt: "2026-12-15T10:30:00.000Z",
    });
    expect(stats.models[1]).toMatchObject({ avgLatencyMs: null, p95LatencyMs: null });
    expect(stats.providers).toEqual([
      { provider: "anthropic", calls: 3, failed: 1, fallbacks: 0, costMicros: 2000, avgLatencyMs: 900 },
      { provider: "openai", calls: 2, failed: 0, fallbacks: 1, costMicros: 500, avgLatencyMs: 700 },
    ]);
    expect(stats.series).toEqual([
      { bucket: "2026-12-15T10:00:00Z", model: "claude-x", calls: 3, failed: 1, tokens: 250, costMicros: 2000 },
      { bucket: "2026-12-15T11:00:00Z", model: "gpt-y", calls: 2, failed: 0, tokens: 170, costMicros: 500 },
    ]);
    expect(stats.errors).toEqual([{ error: "overloaded", provider: "anthropic", count: 1, lastAt: "2026-12-15T10:05:00.000Z" }]);

    expect(captured).toHaveLength(5);
    for (const entry of captured) {
      expect(entry.query).toContain('"usage_records"."tenant_id" = $');
      expect(entry.query).toContain('"usage_records"."kind" = $');
      expect(entry.params).toContain("tenant-1");
      expect(entry.params).toContain("ai");
    }
    const series = captured.find((entry) => entry.query.includes("to_char"))!;
    expect(series.params).toContain("hour");
    const errors = captured.find((entry) => entry.query.includes("left(coalesce"))!;
    expect(errors.query).toContain("limit");
  });
});

describe("usage controller", () => {
  const originalAuthenticate = AuthManager.authenticate;
  const auth = (scopes: Array<"user" | "ai:invoke">, tenant = true) => ({
    user: { id: "user-1", email: "a@acme.test", role: "user" as const },
    method: "api_key" as const,
    provider: "internal" as const,
    apiKeyId: crypto.randomUUID(),
    scopes,
    tenant: tenant
      ? { id: `tenant-${crypto.randomUUID()}`, slug: "acme", name: "Acme", role: "member" as const, settings: { aiTokensPerDay: 5000 } }
      : null,
  });
  let current: ReturnType<typeof auth> = auth(["user"]);
  const app = new Elysia().use(usageController);
  const get = (path: string) => app.handle(new Request(`http://hub.test${path}`));

  beforeEach(() => {
    current = auth(["user"]);
    AuthManager.authenticate = async () => current;
  });
  afterAll(() => {
    AuthManager.authenticate = originalAuthenticate;
  });

  it("answers /usage/ai with cost in USD and validates days", async () => {
    respond = (query) =>
      query.includes("percentile_cont(0.5)")
        ? [[2, 2, 0, 0, 0, 0, "10", "5", "1500000", "100", 100, 100]]
        : query.includes("left(coalesce") || query.includes("to_char")
          ? []
          : query.includes("max(")
            ? [["claude-x", "anthropic", 2, 0, "10", "5", "1500000", "100", 100, new Date("2026-12-15T10:00:00Z")]]
            : [["anthropic", 2, 0, 0, "1500000", "100"]];
    const response = await get("/usage/ai?days=30");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      days: number;
      bucket: string;
      totals: { costUsd: number; costMicros?: number; calls: number };
      models: Array<{ costUsd: number; costMicros?: number }>;
      providers: Array<{ costUsd: number }>;
    };
    expect(body).toMatchObject({ days: 30, bucket: "day", totals: { calls: 2, costUsd: 1.5 } });
    expect(body.totals.costMicros).toBeUndefined();
    expect(body.models[0]).toMatchObject({ costUsd: 1.5 });
    expect(body.models[0]!.costMicros).toBeUndefined();
    expect(body.providers[0]).toMatchObject({ costUsd: 1.5 });
    // This bare app has no global error handler: Elysia answers validation errors with 422.
    expect((await get("/usage/ai?days=91")).status).toBe(422);
    captured = [];
    current = auth(["ai:invoke"]);
    expect((await get("/usage/ai")).status).not.toBe(200);
    current = auth(["user"], false);
    expect((await get("/usage/ai")).status).not.toBe(200);
    // No stats query ran for either.
    expect(captured.filter((entry) => entry.query.includes("percentile_cont"))).toEqual([]);
  });

  it("returns every kind, including service, with cost in USD and the token window", async () => {
    respond = (query) =>
      query.includes("to_char")
        ? [["2026-12-10", "service", 3, 0], ["2026-12-10", "ai", 1, 150]]
        : [
            ["ai", "anthropic", "claude-x", 1, 0, 100, 50, "10500"],
            ["email", "smtp", null, 5, 1, 0, 0, "0"],
            ["service", "github", null, 3, 0, 0, 0, "0"],
            ["task", null, null, 2, 0, 0, 0, "0"],
            ["workflow", null, null, 1, 0, 0, 0, "0"],
          ];
    const response = await get("/usage?days=7");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      days: number;
      rows: Array<{ kind: string; costUsd: number; costMicros?: number }>;
      daily: unknown[];
      aiTokens: { used: number; limit: number; resetAt: string };
    };
    expect(body.days).toBe(7);
    expect(body.rows.map((row) => row.kind)).toEqual(["ai", "email", "service", "task", "workflow"]);
    expect(body.rows[0]!.costUsd).toBe(0.0105);
    expect(body.rows[0]).not.toHaveProperty("costMicros");
    expect(body.daily).toHaveLength(2);
    expect(body.aiTokens).toMatchObject({ used: 0, limit: 5000 });
    expect(Number.isNaN(Date.parse(body.aiTokens.resetAt))).toBe(false);
  });

  it("defaults to 30 days", async () => {
    const response = await get("/usage");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { days: number }).days).toBe(30);
  });

  it("rejects day ranges outside 1..90", async () => {
    for (const days of ["0", "91", "abc", "1.5"]) {
      const response = await get(`/usage?days=${days}`);
      expect(response.status).not.toBe(200);
      expect(response.status).toBeLessThan(500);
    }
    expect(captured.filter((entry) => entry.query.includes("usage_records"))).toEqual([]);
  });

  it("needs the user scope and a tenant", async () => {
    current = auth(["ai:invoke"]);
    expect((await get("/usage")).status).not.toBe(200);
    current = auth(["user"], false);
    expect((await get("/usage")).status).not.toBe(200);
    // Only the failed requests' api usage rows were written; no usage query ran.
    expect(captured.filter((entry) => entry.query.includes("usage_records"))).toEqual([]);
  });

  it("answers 401 without credentials", async () => {
    AuthManager.authenticate = async () => null;
    expect((await get("/usage")).status).toBe(401);
  });
});

describe("usage_kind enum", () => {
  it("every kind in the schema exists in the migrations", () => {
    const dir = join(import.meta.dir, "..", "drizzle");
    const sqlText = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .join("\n");
    const created = sqlText.match(/CREATE TYPE "public"\."usage_kind" AS ENUM\(([^)]*)\)/)?.[1] ?? "";
    const added = [...sqlText.matchAll(/ALTER TYPE "public"\."usage_kind" ADD VALUE '([^']+)'/g)].map((m) => m[1]);
    const inMigrations = new Set([...created.matchAll(/'([^']+)'/g)].map((m) => m[1]).concat(added));
    for (const kind of dbSchema.usageKind.enumValues) {
      expect(inMigrations.has(kind)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- dashboard email rollup

describe("dashboard email rollup", () => {
  const scope = { tenantId: "tenant-1" };

  function rollupQuery(): string {
    const entry = captured.find((item) => item.query.includes("email_rollup"));
    expect(entry).toBeDefined();
    return entry!.query.replace(/\s+/g, " ");
  }

  it("counts emails from one row per email (job id, else event id)", async () => {
    respond = (query) => {
      if (query.includes("email_rollup")) return [[12, 3, 1]];
      if (query.includes("api_usage_events") && query.includes("count(*)")) return [[40, 10, 2]];
      return [];
    };
    const dashboard = await AuthRepository.getDashboard(scope);
    expect(dashboard?.totals).toEqual({
      requests: 40,
      requests24h: 10,
      errors24h: 2,
      emails: 12,
      emails24h: 3,
      failedEmails24h: 1,
    });

    const query = rollupQuery();
    expect(query).toContain('coalesce("email_events"."job_id", "email_events"."id"::text)');
    expect(query).toMatch(/group by coalesce\("email_events"\."job_id", "email_events"\."id"::text\)/);
    expect(query).toContain(') "email_rollup"');
    expect(query).toContain('from (select');
    // The rollup is scoped to the tenant before grouping.
    expect(query).toMatch(/from "email_events" where .*"email_events"\."tenant_id" = \$\d+.* group by/);
  });

  it("picks the best status: sent, then failed, then processing, else queued", async () => {
    await AuthRepository.getDashboard(scope);
    const query = rollupQuery();
    const order = ["= 'sent') then 'sent'", "= 'failed') then 'failed'", "= 'processing') then 'processing'", "else 'queued'"].map(
      (fragment) => query.indexOf(fragment),
    );
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(query).toContain("case when bool_or(\"status\" = 'sent') then 'sent'");
  });

  it("takes the most recent non-null provider, else 'pending'", async () => {
    await AuthRepository.getDashboard(scope);
    const query = rollupQuery();
    expect(query).toContain('array_agg(cast("provider" as text) order by "created_at" desc)');
    expect(query).toContain('filter (where "provider" is not null))[1]');
    expect(query).toContain("'pending')");
  });

  it("limits analytics rollups to the last 24h and groups by status and provider", async () => {
    respond = (query) => {
      const flat = query.replace(/\s+/g, " ");
      if (flat.endsWith('group by "email_status" order by count(*) desc')) return [["sent", 5], ["failed", 1]];
      if (flat.endsWith('group by "email_provider" order by count(*) desc')) return [["smtp", 4], ["pending", 2]];
      if (flat.includes("email_rollup")) return [[6, 1]];
      if (flat.includes("count(distinct")) return [[10, 2, 3, "12.4"]];
      return [];
    };
    const analytics = await AuthRepository.getAnalytics(scope);
    expect(analytics?.totals).toMatchObject({ requests: 10, errors: 2, activeUsers: 3, averageDurationMs: 12, emails: 6, failedEmails: 1, failureRate: 0.2 });
    expect(analytics?.emailsByStatus).toEqual([{ name: "sent", count: 5 }, { name: "failed", count: 1 }]);
    expect(analytics?.emailsByProvider).toEqual([{ name: "smtp", count: 4 }, { name: "pending", count: 2 }]);

    const rollups = captured.filter((entry) => entry.query.includes("email_rollup"));
    expect(rollups).toHaveLength(3);
    for (const entry of rollups) {
      expect(entry.query).toContain('"email_events"."created_at" > $');
      expect(entry.params).toContain("tenant-1");
    }
  });

  it("reports a zero failure rate without requests and returns null without a database", async () => {
    const analytics = await AuthRepository.getAnalytics(scope);
    expect(analytics?.totals).toMatchObject({ requests: 0, failureRate: 0, emails: 0 });
    fakeDb = null;
    expect(await AuthRepository.getDashboard(scope)).toBeNull();
    expect(await AuthRepository.getAnalytics(scope)).toBeNull();
  });
});

describe("AuthRepository writes", () => {
  it("recordUsage stores the caller's tenant, user, key and method", async () => {
    await AuthRepository.recordUsage({
      auth: {
        user: { id: "user-1", email: "a@acme.test", role: "user" },
        method: "api_key",
        provider: "internal",
        apiKeyId: "key-1",
        scopes: ["user"],
        tenant: { id: "tenant-1", slug: "acme", name: "Acme", role: "member", settings: {} },
      },
      requestId: "req-1",
      method: "GET",
      path: "/api/usage",
      statusCode: 200,
      durationMs: 5,
    });
    expect(insertedValues(captured[0]!)).toMatchObject({
      tenant_id: "tenant-1",
      user_id: "user-1",
      api_key_id: "key-1",
      auth_method: "api_key",
      request_id: "req-1",
      status_code: 200,
    });
  });

  it("recordLog truncates long messages", async () => {
    await AuthRepository.recordLog({ level: "error", message: "x".repeat(5000) });
    expect(String(insertedValues(captured[0]!).message)).toHaveLength(2000);
  });

  it("safe returns the fallback when the operation fails", async () => {
    expect(await AuthRepository.safe(Promise.reject(new Error("down")), "fallback")).toBe("fallback");
    expect(await AuthRepository.safe(Promise.reject(Object.assign(new Error("cancel"), { code: "57014" })), 1)).toBe(1);
    expect(await AuthRepository.safe(Promise.resolve("ok"), "fallback")).toBe("ok");
  });
});

// ------------------------------------------------------------ realtime signals

describe("realtime signals from writes", () => {
  let pubsub: ReturnType<typeof createFakePubSub>;
  const signals = () => pubsub.published.map((entry) => ({ channel: entry.channel, ...JSON.parse(entry.message) }));

  beforeEach(() => {
    pubsub = createFakePubSub();
    useRedisClientForTests(pubsub.client);
    resetTenantEventsForTests();
  });

  afterEach(() => {
    useRedisClientForTests(null);
    resetTenantEventsForTests();
  });

  it("recordEmailEvent publishes an email signal with the job id and status", async () => {
    await AuthRepository.recordEmailEvent({
      tenantId: "tenant-1",
      userId: "user-1",
      jobId: "job-1",
      to: "a@example.test",
      subject: "Hi",
      status: "processing",
    });
    await until(() => pubsub.published.length === 1);
    expect(signals()[0]).toMatchObject({
      channel: "hub:events:tenant-1",
      v: 1,
      type: "email",
      tenantId: "tenant-1",
      userId: "user-1",
      id: "job-1",
      status: "processing",
    });
    // Signal only: no address, subject or body.
    expect(pubsub.published[0]!.message).not.toContain("example.test");
  });

  it("recordLog publishes a log signal only for tenant logs", async () => {
    await AuthRepository.recordLog({ level: "info", message: "platform" });
    await AuthRepository.recordLog({ level: "info", message: "tenant", tenantId: "tenant-1", userId: "user-1" });
    await until(() => pubsub.published.length === 1);
    expect(signals()[0]).toMatchObject({ type: "log", tenantId: "tenant-1", userId: "user-1" });
  });

  it("recordUsage publishes a usage signal, except for the dashboard's own reads", async () => {
    const auth = {
      user: { id: "user-1", email: "a@acme.test", role: "user" as const },
      method: "session" as const,
      provider: "better-auth" as const,
      scopes: ["user" as const],
      tenant: { id: "tenant-1", slug: "acme", name: "Acme", role: "member" as const, settings: {} },
    };
    const base = { auth, requestId: "r", method: "GET", statusCode: 200, durationMs: 1 };
    await AuthRepository.recordUsage({ ...base, path: "/api/dashboard/usage" });
    await AuthRepository.recordUsage({ ...base, path: "/api/dashboard" });
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(0);
    await AuthRepository.recordUsage({ ...base, path: "/api/emails" });
    await until(() => pubsub.published.length === 1);
    expect(signals()[0]).toMatchObject({ type: "usage", tenantId: "tenant-1", userId: "user-1" });
  });

  it("UsageMeter.record publishes a usage signal", async () => {
    await UsageMeter.record({ tenantId: "tenant-1", kind: "ai", userId: "user-1" });
    await until(() => pubsub.published.length === 1);
    expect(signals()[0]).toMatchObject({ type: "usage", tenantId: "tenant-1", userId: "user-1" });
  });

  it("does not publish when the write fails", async () => {
    respond = () => {
      throw new Error("insert failed");
    };
    await AuthRepository.safe(
      AuthRepository.recordEmailEvent({ tenantId: "tenant-1", to: "a@x.test", subject: "s", status: "sent" }),
      undefined,
    );
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(0);
  });

  it("workflow run changes publish workflow signals", async () => {
    respond = (query) => (query.includes("returning") ? [["run-1", "tenant-1", "user-1"]] : []);
    await postgresRunStore.finish("run-1", "succeeded", null, null);
    await WorkflowRepository.cancelRun("tenant-1", "run-1");
    await postgresRunStore.saveStep("run-1", "step", { status: "succeeded" } as never);
    await until(() => pubsub.published.length === 3);
    expect(signals().map((signal) => [signal.type, signal.id, signal.status])).toEqual([
      ["workflow", "run-1", "succeeded"],
      ["workflow", "run-1", "cancelled"],
      ["workflow", "run-1", undefined],
    ]);
    expect(signals().every((signal) => signal.tenantId === "tenant-1" && signal.userId === "user-1")).toBe(true);
  });
});

// ---------------------------------------------------------------- Better Auth

describe("Better Auth instance", () => {
  const originalSend = EmailService.send;
  let sent: Array<{ to: string; subject: string; body?: string }> = [];

  beforeEach(() => {
    sent = [];
    EmailService.send = (async (data: { to: string; subject: string; body?: string }) => {
      sent.push(data);
      return {} as never;
    }) as typeof EmailService.send;
    process.env.APP_NAME = "Acme Mail";
    process.env.DASHBOARD_URL = "https://dash.acme.test/";
    resetEnvForTests();
    useAuthForTests(undefined);
  });

  afterEach(() => {
    EmailService.send = originalSend;
    useAuthForTests(undefined);
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

  it("uses APP_NAME as the app name and in the subjects of the emails it sends", async () => {
    const auth = getAuth();
    expect(auth.options.appName).toBe("Acme Mail");
    const user = { id: "u1", email: "a@acme.test", name: "A", emailVerified: false, createdAt: new Date(), updatedAt: new Date() };

    await auth.options.emailAndPassword!.sendResetPassword!({ user, url: "https://x/reset", token: "t" } as never);
    await auth.options.emailVerification!.sendVerificationEmail!({ user, url: "https://x/verify", token: "t" } as never);
    await flush();

    expect(sent.map((email) => email.subject)).toEqual(["Reset your Acme Mail password", "Verify your Acme Mail email"]);
    expect(sent[0]!.to).toBe("a@acme.test");
    expect(sent[0]!.body).toContain("https://x/reset");
    expect(sent[1]!.body).toContain("https://x/verify");
  });

  it("sends invitations with a dashboard link and the app name", async () => {
    const auth = getAuth();
    const organizationPlugin = auth.options.plugins.find((plugin) => plugin.id === "organization") as unknown as {
      options: { sendInvitationEmail: (data: unknown) => Promise<void> };
    };
    await organizationPlugin.options.sendInvitationEmail({
      id: "inv-1",
      email: "new@acme.test",
      organization: { name: "Acme" },
      inviter: { user: { name: "", email: "boss@acme.test" } },
    });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("You're invited to Acme on Acme Mail");
    expect(sent[0]!.body).toContain("boss@acme.test invited you to Acme.");
    expect(sent[0]!.html).toContain("https://dash.acme.test/#/invite/inv-1");
    expect(sent[0]!.body).toContain("https://dash.acme.test/#/invite/inv-1");
  });

  it("does not fail the auth flow when queueing the email fails", async () => {
    EmailService.send = (async () => {
      throw new Error("queue down");
    }) as typeof EmailService.send;
    const auth = getAuth();
    const user = { id: "u1", email: "a@acme.test", name: "A", emailVerified: false, createdAt: new Date(), updatedAt: new Date() };
    await expect(
      auth.options.emailAndPassword!.sendResetPassword!({ user, url: "https://x/reset", token: "t" } as never),
    ).resolves.toBeUndefined();
    await flush();
  });

  it("defaults the app name to Rinci Hub", () => {
    delete process.env.APP_NAME;
    resetEnvForTests();
    expect(getAuth().options.appName).toBe("Rinci Hub");
  });

  it("refuses to start without a database", () => {
    fakeDb = null;
    expect(() => getAuth()).toThrow("Better Auth needs DATABASE_URL");
  });
});
