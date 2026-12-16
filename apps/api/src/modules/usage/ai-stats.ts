import { and, desc, eq, gt, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { usageRecords } from "../../db/schema";

/**
 * AI gateway statistics from usage_records (kind "ai"). Every attempt at a
 * provider is one row: a call that fell back to a second provider is two
 * rows, the first failed. So "calls" counts attempts, and a fallback is a
 * successful attempt whose `metadata.attempt` is above 1.
 */

export type AiBucket = "hour" | "day";

export interface AiTotals {
  calls: number;
  succeeded: number;
  failed: number;
  fallbacks: number;
  streamed: number;
  /** Calls made by workflow steps (they carry a run id). */
  fromWorkflows: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  /** Latency of successful calls, in ms; null without any. */
  avgLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
}

export interface AiModelStats {
  model: string;
  provider: string;
  calls: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  lastUsedAt: string;
}

export interface AiProviderStats {
  provider: string;
  calls: number;
  failed: number;
  fallbacks: number;
  costMicros: number;
  avgLatencyMs: number | null;
}

export interface AiSeriesPoint {
  /** Start of the hour or day, UTC, ISO 8601. */
  bucket: string;
  model: string;
  calls: number;
  failed: number;
  tokens: number;
  costMicros: number;
}

export interface AiErrorStats {
  error: string;
  provider: string;
  count: number;
  lastAt: string;
}

export interface AiStatsResult {
  bucket: AiBucket;
  since: string;
  until: string;
  totals: AiTotals;
  models: AiModelStats[];
  providers: AiProviderStats[];
  series: AiSeriesPoint[];
  errors: AiErrorStats[];
}

/** Hourly points up to two days, daily beyond. */
export function aiBucketFor(days: number): AiBucket {
  return days <= 2 ? "hour" : "day";
}

const r = usageRecords;
const ok = sql`${r.success}`;
const attempt = sql`(${r.metadata}->>'attempt')::int`;
const asInt = (value: unknown) => Number(value ?? 0);
const asMs = (value: unknown) => (value === null || value === undefined ? null : Math.round(Number(value)));
const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString());

function emptyTotals(): AiTotals {
  return {
    calls: 0,
    succeeded: 0,
    failed: 0,
    fallbacks: 0,
    streamed: 0,
    fromWorkflows: 0,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
    avgLatencyMs: null,
    p50LatencyMs: null,
    p95LatencyMs: null,
  };
}

export const AiStats = {
  async summary(tenantId: string, days: number, now = new Date()): Promise<AiStatsResult> {
    const bucket = aiBucketFor(days);
    const since = new Date(now.getTime() - days * 24 * 3600_000);
    const base = { bucket, since: since.toISOString(), until: now.toISOString() };
    const db = getDatabase();
    if (!db) return { ...base, totals: emptyTotals(), models: [], providers: [], series: [], errors: [] };

    const scope = and(eq(r.tenantId, tenantId), eq(r.kind, "ai"), gt(r.createdAt, since));
    const model = sql<string>`coalesce(${r.model}, 'unknown')`;
    const provider = sql<string>`coalesce(${r.provider}, 'unknown')`;
    const truncated = sql<string>`to_char(date_trunc(${bucket}, ${r.createdAt} at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:00:00"Z"')`;
    const error = sql<string>`left(coalesce(${r.metadata}->>'error', 'Unknown error'), 200)`;

    const [totalRows, modelRows, providerRows, seriesRows, errorRows] = await Promise.all([
      db
        .select({
          calls: sql<number>`count(*)::int`,
          succeeded: sql<number>`count(*) filter (where ${ok})::int`,
          failed: sql<number>`count(*) filter (where not ${ok})::int`,
          fallbacks: sql<number>`count(*) filter (where ${ok} and ${attempt} > 1)::int`,
          streamed: sql<number>`count(*) filter (where ${r.metadata}->>'stream' = 'true')::int`,
          fromWorkflows: sql<number>`count(*) filter (where ${r.refId} is not null)::int`,
          inputTokens: sql<number>`coalesce(sum(${r.inputTokens}), 0)::bigint`,
          outputTokens: sql<number>`coalesce(sum(${r.outputTokens}), 0)::bigint`,
          costMicros: sql<number>`coalesce(sum(${r.costMicros}), 0)::bigint`,
          avgLatencyMs: sql<number | null>`avg(${r.durationMs}) filter (where ${ok})`,
          p50LatencyMs: sql<number | null>`percentile_cont(0.5) within group (order by ${r.durationMs}) filter (where ${ok})`,
          p95LatencyMs: sql<number | null>`percentile_cont(0.95) within group (order by ${r.durationMs}) filter (where ${ok})`,
        })
        .from(r)
        .where(scope),
      db
        .select({
          model,
          provider,
          calls: sql<number>`count(*)::int`,
          failed: sql<number>`count(*) filter (where not ${ok})::int`,
          inputTokens: sql<number>`coalesce(sum(${r.inputTokens}), 0)::bigint`,
          outputTokens: sql<number>`coalesce(sum(${r.outputTokens}), 0)::bigint`,
          costMicros: sql<number>`coalesce(sum(${r.costMicros}), 0)::bigint`,
          avgLatencyMs: sql<number | null>`avg(${r.durationMs}) filter (where ${ok})`,
          p95LatencyMs: sql<number | null>`percentile_cont(0.95) within group (order by ${r.durationMs}) filter (where ${ok})`,
          lastUsedAt: sql<string>`max(${r.createdAt})`,
        })
        .from(r)
        .where(scope)
        .groupBy(sql`1`, sql`2`)
        .orderBy(desc(sql`3`)),
      db
        .select({
          provider,
          calls: sql<number>`count(*)::int`,
          failed: sql<number>`count(*) filter (where not ${ok})::int`,
          fallbacks: sql<number>`count(*) filter (where ${ok} and ${attempt} > 1)::int`,
          costMicros: sql<number>`coalesce(sum(${r.costMicros}), 0)::bigint`,
          avgLatencyMs: sql<number | null>`avg(${r.durationMs}) filter (where ${ok})`,
        })
        .from(r)
        .where(scope)
        .groupBy(sql`1`)
        .orderBy(desc(sql`2`)),
      db
        .select({
          bucket: truncated,
          model,
          calls: sql<number>`count(*)::int`,
          failed: sql<number>`count(*) filter (where not ${ok})::int`,
          tokens: sql<number>`coalesce(sum(${r.inputTokens} + ${r.outputTokens}), 0)::bigint`,
          costMicros: sql<number>`coalesce(sum(${r.costMicros}), 0)::bigint`,
        })
        .from(r)
        .where(scope)
        .groupBy(sql`1`, sql`2`)
        .orderBy(sql`1`),
      db
        .select({
          error,
          provider,
          count: sql<number>`count(*)::int`,
          lastAt: sql<string>`max(${r.createdAt})`,
        })
        .from(r)
        .where(and(scope, sql`not ${ok}`))
        .groupBy(sql`1`, sql`2`)
        .orderBy(desc(sql`3`))
        .limit(10),
    ]);

    const t = totalRows[0];
    return {
      ...base,
      totals: t
        ? {
            calls: asInt(t.calls),
            succeeded: asInt(t.succeeded),
            failed: asInt(t.failed),
            fallbacks: asInt(t.fallbacks),
            streamed: asInt(t.streamed),
            fromWorkflows: asInt(t.fromWorkflows),
            inputTokens: asInt(t.inputTokens),
            outputTokens: asInt(t.outputTokens),
            costMicros: asInt(t.costMicros),
            avgLatencyMs: asMs(t.avgLatencyMs),
            p50LatencyMs: asMs(t.p50LatencyMs),
            p95LatencyMs: asMs(t.p95LatencyMs),
          }
        : emptyTotals(),
      models: modelRows.map((row) => ({
        model: row.model,
        provider: row.provider,
        calls: asInt(row.calls),
        failed: asInt(row.failed),
        inputTokens: asInt(row.inputTokens),
        outputTokens: asInt(row.outputTokens),
        costMicros: asInt(row.costMicros),
        avgLatencyMs: asMs(row.avgLatencyMs),
        p95LatencyMs: asMs(row.p95LatencyMs),
        lastUsedAt: iso(row.lastUsedAt),
      })),
      providers: providerRows.map((row) => ({
        provider: row.provider,
        calls: asInt(row.calls),
        failed: asInt(row.failed),
        fallbacks: asInt(row.fallbacks),
        costMicros: asInt(row.costMicros),
        avgLatencyMs: asMs(row.avgLatencyMs),
      })),
      series: seriesRows.map((row) => ({
        bucket: row.bucket,
        model: row.model,
        calls: asInt(row.calls),
        failed: asInt(row.failed),
        tokens: asInt(row.tokens),
        costMicros: asInt(row.costMicros),
      })),
      errors: errorRows.map((row) => ({
        error: row.error,
        provider: row.provider,
        count: asInt(row.count),
        lastAt: iso(row.lastAt),
      })),
    };
  },
};
