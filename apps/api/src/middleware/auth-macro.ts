import { Elysia, status } from "elysia";
import { env } from "../config/env";
import { AuthManager } from "../modules/auth/service";
import type { AuthContext } from "../modules/auth/types";
import { AppError, createErrorResponse, ErrorResponses } from "../libs/errors";
import { logger } from "../libs/logger";
import { RateLimiter } from "../libs/rate-limit";
import { AuthRepository } from "../modules/auth/repository";

const identityRateLimiter = new RateLimiter({
  keyPrefix: "auth-identity",
  limit: 120,
  windowMs: 60_000,
});

const tenantRateLimiter = new RateLimiter({
  keyPrefix: "tenant-requests",
  limit: 600,
  windowMs: 60_000,
});

function identityKey(auth: AuthContext) {
  if (auth.apiKeyId) return `api-key:${auth.apiKeyId}`;
  return `user:${auth.user.id}`;
}

function setRateHeaders(
  set: { headers: Record<string, string | number> },
  prefix: string,
  rate: { limit: number; remaining: number; resetAt: number },
) {
  set.headers[`${prefix}-limit`] = String(rate.limit);
  set.headers[`${prefix}-remaining`] = String(rate.remaining);
  set.headers[`${prefix}-reset`] = String(Math.floor(rate.resetAt / 1000));
}

export const authMacro = new Elysia({ name: "auth-macro" }).macro({
  auth: {
    async resolve({ request, set }) {
      let auth: AuthContext | null;
      try {
        auth = await AuthManager.authenticate(request);
      } catch (error) {
        if (error instanceof AppError) {
          logger.warn({ code: error.code, reason: error.message }, "Tenant resolution rejected request");
          return status(error.statusCode as 403, createErrorResponse(error, request.url) as never);
        }
        throw error;
      }

      if (!auth) {
        return status(401, createErrorResponse(ErrorResponses.unauthorized(), request.url));
      }

      const identityRate = await identityRateLimiter.increment(identityKey(auth));
      setRateHeaders(set, "x-auth-ratelimit", identityRate);

      const tenantRate = auth.tenant
        ? await tenantRateLimiter.increment(
            auth.tenant.id,
            auth.tenant.settings.requestsPerMinute ?? env.TENANT_DEFAULT_REQUESTS_PER_MINUTE,
          )
        : null;
      if (tenantRate) setRateHeaders(set, "x-tenant-ratelimit", tenantRate);

      const exceeded = identityRate.exceeded ? identityRate : tenantRate?.exceeded ? tenantRate : null;
      if (exceeded) {
        const meta = AuthManager.getRequestMeta(request);
        logger.warn(
          { limiter: exceeded === identityRate ? "identity" : "tenant", limit: exceeded.limit },
          "Rate limit exceeded",
        );
        await AuthRepository.safe(
          AuthRepository.recordUsage({
            auth,
            requestId: meta.requestId,
            method: request.method,
            path: new URL(request.url).pathname,
            statusCode: 429,
            durationMs: 0,
            ip: meta.ip,
            userAgent: meta.userAgent,
            errorCode: "RATE_LIMITED",
          }),
          undefined,
        );
        set.headers["retry-after"] = String(exceeded.retryAfterSec);
        return status(
          429,
          createErrorResponse(
            ErrorResponses.validationError(
              exceeded === identityRate ? "API key limit exceeded" : "Tenant request limit exceeded",
            ),
            request.url,
          ),
        );
      }

      return { auth };
    },
  },
});
