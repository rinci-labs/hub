import { and, desc, eq, gt, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { usageRecords } from "../../db/schema";
import { getContext } from "../../libs/context";
import { logger } from "../../libs/logger";
import { publishTenantEvent } from "../../libs/events";

export type UsageKind = "email" | "ai" | "task" | "workflow" | "service";

export interface UsageInput {
  tenantId?: string | null;
  kind: UsageKind;
  provider?: string | null;
  model?: string | null;
  units?: number;
  inputTokens?: number;
  outputTokens?: number;
  costMicros?: number | null;
  success?: boolean;
  durationMs?: number | null;
  refId?: string | null;
  userId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UsageRow {
  kind: UsageKind;
  provider: string | null;
  model: string | null;
  units: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface UsageDay {
  day: string;
  kind: UsageKind;
  units: number;
  tokens: number;
}

/** Cost in micro-USD from per-million-token prices; null when no price is known. */
export function costMicros(
  pricing: { inputPerMTok: number; outputPerMTok: number } | undefined,
  inputTokens: number,
  outputTokens: number,
): number | null {
  if (!pricing) return null;
  return Math.round(inputTokens * pricing.inputPerMTok + outputTokens * pricing.outputPerMTok);
}

/**
 * One metering path for every channel. Recording never throws: a metering
 * failure must not fail the email, AI call or workflow it describes.
 */
export const UsageMeter = {
  async record(input: UsageInput): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const context = getContext();
    try {
      await db.insert(usageRecords).values({
        tenantId: input.tenantId ?? context?.tenantId ?? null,
        kind: input.kind,
        provider: input.provider ?? null,
        model: input.model ?? null,
        units: input.units ?? 1,
        inputTokens: input.inputTokens ?? 0,
        outputTokens: input.outputTokens ?? 0,
        costMicros: input.costMicros ?? null,
        success: input.success ?? true,
        durationMs: input.durationMs == null ? null : Math.round(input.durationMs),
        refId: input.refId ?? null,
        userId: input.userId ?? context?.userId ?? null,
        requestId: input.requestId ?? context?.requestId ?? null,
        metadata: input.metadata ?? {},
      });
      publishTenantEvent({
        type: "usage",
        tenantId: input.tenantId ?? context?.tenantId,
        userId: input.userId ?? context?.userId,
      });
    } catch (error) {
      logger.error({ err: error, kind: input.kind }, "Failed to record usage");
    }
  },

  /** Totals per kind/provider/model for one tenant over the last `days` days. */
  async summary(tenantId: string, days: number): Promise<{ rows: UsageRow[]; daily: UsageDay[] }> {
    const db = getDatabase();
    if (!db) return { rows: [], daily: [] };
    const since = new Date(Date.now() - days * 24 * 3600_000);
    const scope = and(eq(usageRecords.tenantId, tenantId), gt(usageRecords.createdAt, since));

    const [rows, daily] = await Promise.all([
      db
        .select({
          kind: usageRecords.kind,
          provider: usageRecords.provider,
          model: usageRecords.model,
          units: sql<number>`coalesce(sum(${usageRecords.units}) filter (where ${usageRecords.success}), 0)::int`,
          failures: sql<number>`count(*) filter (where not ${usageRecords.success})::int`,
          inputTokens: sql<number>`coalesce(sum(${usageRecords.inputTokens}), 0)::int`,
          outputTokens: sql<number>`coalesce(sum(${usageRecords.outputTokens}), 0)::int`,
          costMicros: sql<number>`coalesce(sum(${usageRecords.costMicros}), 0)::bigint`,
        })
        .from(usageRecords)
        .where(scope)
        .groupBy(usageRecords.kind, usageRecords.provider, usageRecords.model)
        .orderBy(usageRecords.kind),
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${usageRecords.createdAt}), 'YYYY-MM-DD')`,
          kind: usageRecords.kind,
          units: sql<number>`coalesce(sum(${usageRecords.units}), 0)::int`,
          tokens: sql<number>`coalesce(sum(${usageRecords.inputTokens} + ${usageRecords.outputTokens}), 0)::int`,
        })
        .from(usageRecords)
        .where(scope)
        .groupBy(sql`1`, usageRecords.kind)
        .orderBy(desc(sql`1`)),
    ]);

    return {
      rows: rows.map((row) => ({ ...row, costMicros: Number(row.costMicros) })),
      daily,
    };
  },
};
