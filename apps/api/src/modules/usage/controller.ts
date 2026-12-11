import { Elysia } from "elysia";
import { z } from "zod";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { AuthManager } from "../auth/service";
import { requireTenant } from "../tenants/policy";
import { TenantQuota } from "../tenants/quota";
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
);
