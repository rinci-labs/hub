import { Elysia } from "elysia";
import { z } from "zod";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { AuthManager } from "../auth/service";
import { requireTenant } from "../tenants/policy";
import { TenantQuota } from "../tenants/quota";
import { AiStats } from "./ai-stats";
import { UsageMeter } from "./meter";

const KindSchema = z.enum(["email", "ai", "task", "workflow", "service"]);

const UsageResponse = z.object({
  days: z.number(),
  rows: z.array(
    z.object({
      kind: KindSchema,
      provider: z.string().nullable(),
      model: z.string().nullable(),
      units: z.number(),
      failures: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      costUsd: z.number(),
    }),
  ),
  daily: z.array(z.object({ day: z.string(), kind: KindSchema, units: z.number(), tokens: z.number() })),
  aiTokens: z.object({ used: z.number(), limit: z.number(), resetAt: z.string() }),
});

const Ms = z.number().nullable();

const AiStatsResponse = z.object({
  days: z.number(),
  bucket: z.enum(["hour", "day"]),
  since: z.string(),
  until: z.string(),
  totals: z.object({
    calls: z.number(),
    succeeded: z.number(),
    failed: z.number(),
    fallbacks: z.number(),
    streamed: z.number(),
    fromWorkflows: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number(),
    avgLatencyMs: Ms,
    p50LatencyMs: Ms,
    p95LatencyMs: Ms,
  }),
  models: z.array(
    z.object({
      model: z.string(),
      provider: z.string(),
      calls: z.number(),
      failed: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      costUsd: z.number(),
      avgLatencyMs: Ms,
      p95LatencyMs: Ms,
      lastUsedAt: z.string(),
    }),
  ),
  providers: z.array(
    z.object({
      provider: z.string(),
      calls: z.number(),
      failed: z.number(),
      fallbacks: z.number(),
      costUsd: z.number(),
      avgLatencyMs: Ms,
    }),
  ),
  series: z.array(
    z.object({
      bucket: z.string(),
      model: z.string(),
      calls: z.number(),
      failed: z.number(),
      tokens: z.number(),
      costUsd: z.number(),
    }),
  ),
  errors: z.array(z.object({ error: z.string(), provider: z.string(), count: z.number(), lastAt: z.string() })),
});

const usd = (micros: number) => micros / 1_000_000;

/** Metered usage of every channel for the current tenant. */
export const usageController = new Elysia({ prefix: "/usage" }).use(authHub).get(
  "/",
  async ({ auth, query }) => {
    AuthManager.requireScope(auth, "user");
    const tenant = requireTenant(auth);
    const [summary, aiTokens] = await Promise.all([
      UsageMeter.summary(tenant.id, query.days),
      TenantQuota.aiTokenWindow(tenant),
    ]);
    return {
      days: query.days,
      rows: summary.rows.map(({ costMicros, ...row }) => ({ ...row, costUsd: costMicros / 1_000_000 })),
      daily: summary.daily,
      aiTokens,
    };
  },
  {
    auth: true,
    query: z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }),
    response: {
      200: UsageResponse,
      401: ErrorModel.unauthorized,
      403: ErrorModel.forbidden,
      500: ErrorModel.internal,
    },
    detail: {
      tags: ["Usage"],
      summary: "Usage by channel, provider and model",
      description: "Emails sent, AI calls and tokens (with cost when pricing is configured), tasks and workflow runs.",
    },
  },
)
  .get(
    "/ai",
    async ({ auth, query }) => {
      AuthManager.requireScope(auth, "user");
      const tenant = requireTenant(auth);
      const stats = await AiStats.summary(tenant.id, query.days);
      return {
        days: query.days,
        bucket: stats.bucket,
        since: stats.since,
        until: stats.until,
        totals: (({ costMicros, ...rest }) => ({ ...rest, costUsd: usd(costMicros) }))(stats.totals),
        models: stats.models.map(({ costMicros, ...rest }) => ({ ...rest, costUsd: usd(costMicros) })),
        providers: stats.providers.map(({ costMicros, ...rest }) => ({ ...rest, costUsd: usd(costMicros) })),
        series: stats.series.map(({ costMicros, ...rest }) => ({ ...rest, costUsd: usd(costMicros) })),
        errors: stats.errors,
      };
    },
    {
      auth: true,
      query: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
      response: {
        200: AiStatsResponse,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Usage"],
        summary: "AI gateway statistics",
        description:
          "Calls, failures, fallbacks, tokens, cost and latency (average, p50, p95) for the current tenant, " +
          "per model and provider, over time (hourly up to 2 days, daily beyond), and the most common errors. " +
          "Every provider attempt counts as a call; a fallback is a successful attempt after a failed one.",
      },
    },
  );
