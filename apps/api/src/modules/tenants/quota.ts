import { env } from "../../config/env";
import type { TenantSettings } from "../../db/schema";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { RateLimiter } from "../../libs/rate-limit";

/**
 * Per-tenant budgets shared by every channel (email, AI, workflows).
 * Each budget reads its limit from the tenant's settings, falling back to the
 * platform default from env. Counters live in Redis (memory when Redis is down).
 */
type TenantRef = { id: string; settings: TenantSettings };

/** Provider test sends per tenant per minute. Fixed: tests are for setup, not bulk sending. */
export const PROVIDER_TESTS_PER_MINUTE = 10;

const limiters = {
  emails: new RateLimiter({ keyPrefix: "tenant-emails", limit: 120, windowMs: 60_000 }),
  aiRequests: new RateLimiter({ keyPrefix: "tenant-ai-requests", limit: 60, windowMs: 60_000 }),
  aiTokens: new RateLimiter({ keyPrefix: "tenant-ai-tokens", limit: 1_000_000, windowMs: 24 * 3600_000 }),
  services: new RateLimiter({ keyPrefix: "tenant-service-requests", limit: 120, windowMs: 60_000 }),
  providerTests: new RateLimiter({ keyPrefix: "tenant-provider-tests", limit: PROVIDER_TESTS_PER_MINUTE, windowMs: 60_000 }),
};

export function emailsPerMinute(settings: TenantSettings): number {
  return settings.emailsPerMinute ?? env.TENANT_DEFAULT_EMAILS_PER_MINUTE;
}

export function aiRequestsPerMinute(settings: TenantSettings): number {
  return settings.aiRequestsPerMinute ?? env.TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE;
}

/** 0 means unlimited. */
export function aiTokensPerDay(settings: TenantSettings): number {
  return settings.aiTokensPerDay ?? env.TENANT_DEFAULT_AI_TOKENS_PER_DAY;
}

export function serviceRequestsPerMinute(settings: TenantSettings): number {
  return settings.serviceRequestsPerMinute ?? env.TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE;
}

export const TenantQuota = {
  /** Count one service gateway call; throws 429 once the per-minute budget is spent. */
  async consumeServiceRequest(tenant: TenantRef): Promise<void> {
    const rate = await limiters.services.increment(tenant.id, serviceRequestsPerMinute(tenant.settings));
    if (rate.exceeded) {
      logger.warn({ limit: rate.limit }, "Tenant service gateway rate limit exceeded");
      throw ErrorResponses.tooManyRequests(
        `Tenant service gateway limit of ${rate.limit} calls/minute exceeded; retry in ${rate.retryAfterSec}s`,
      );
    }
  },

  /** Count one provider test send; throws 429 once the per-minute budget is spent. */
  async consumeProviderTest(tenant: TenantRef): Promise<void> {
    const rate = await limiters.providerTests.increment(tenant.id);
    if (rate.exceeded) {
      logger.warn({ limit: rate.limit }, "Tenant provider test rate limit exceeded");
      throw ErrorResponses.tooManyRequests(
        `Provider test limit of ${rate.limit}/minute exceeded; retry in ${rate.retryAfterSec}s`,
      );
    }
  },

  /** Count one email; throws 429 once the per-minute budget is spent. */
  async consumeEmail(tenant: TenantRef): Promise<void> {
    const rate = await limiters.emails.increment(tenant.id, emailsPerMinute(tenant.settings));
    if (rate.exceeded) {
      logger.warn({ limit: rate.limit }, "Tenant email rate limit exceeded");
      throw ErrorResponses.tooManyRequests(
        `Tenant email limit of ${rate.limit}/minute exceeded; retry in ${rate.retryAfterSec}s`,
      );
    }
  },

  /**
   * Count one AI request and check the token budget has room left.
   * Tokens are only known after the call; add them with `addAiTokens`.
   */
  async consumeAiRequest(tenant: TenantRef): Promise<void> {
    const tokenLimit = aiTokensPerDay(tenant.settings);
    if (tokenLimit > 0) {
      const tokens = await limiters.aiTokens.peek(tenant.id, tokenLimit);
      if (tokens.exceeded) {
        logger.warn({ limit: tokenLimit }, "Tenant AI token budget exhausted");
        throw ErrorResponses.tooManyRequests(
          `Tenant AI token budget of ${tokenLimit}/24h is used up; retry in ${tokens.retryAfterSec}s`,
        );
      }
    }
    const rate = await limiters.aiRequests.increment(tenant.id, aiRequestsPerMinute(tenant.settings));
    if (rate.exceeded) {
      logger.warn({ limit: rate.limit }, "Tenant AI rate limit exceeded");
      throw ErrorResponses.tooManyRequests(
        `Tenant AI limit of ${rate.limit} requests/minute exceeded; retry in ${rate.retryAfterSec}s`,
      );
    }
  },

  async addAiTokens(tenant: TenantRef, tokens: number): Promise<void> {
    if (tokens <= 0 || aiTokensPerDay(tenant.settings) === 0) return;
    await limiters.aiTokens.incrementBy(tenant.id, tokens, aiTokensPerDay(tenant.settings));
  },

  /** Current AI token use, for the usage API. */
  async aiTokenWindow(tenant: TenantRef): Promise<{ used: number; limit: number; resetAt: string }> {
    const limit = aiTokensPerDay(tenant.settings);
    const state = await limiters.aiTokens.peek(tenant.id, limit || Number.MAX_SAFE_INTEGER);
    return { used: state.count, limit, resetAt: new Date(state.resetAt).toISOString() };
  },
};
