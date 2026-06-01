import { Elysia, status } from "elysia";
import { AuthManager } from "../modules/auth/service";
import { createErrorResponse, ErrorResponses } from "../libs/errors";
import { RateLimiter } from "../libs/rate-limit";
import { AuthRepository } from "../modules/auth/repository";

const authenticatedRateLimiter = new RateLimiter({
  keyPrefix: "auth-identity",
  limit: 120,
  windowMs: 60_000,
});

function rateLimitKey(auth: NonNullable<Awaited<ReturnType<typeof AuthManager.authenticate>>>) {
  if (auth.apiKeyId) return `api-key:${auth.apiKeyId}`;
  return `user:${auth.user.id}`;
}

export const authMacro = new Elysia({ name: "auth-macro" }).macro({
  auth: {
    async resolve({ request, set }) {

      const auth = await AuthManager.authenticate(request);
      if (!auth) {
        return status(
          401,
          createErrorResponse(ErrorResponses.unauthorized(), request.url),
        );
      }

      const rate = await authenticatedRateLimiter.increment(rateLimitKey(auth));
      set.headers["x-auth-ratelimit-limit"] = String(rate.limit);
      set.headers["x-auth-ratelimit-remaining"] = String(rate.remaining);
      set.headers["x-auth-ratelimit-reset"] = String(Math.floor(rate.resetAt / 1000));

      if (rate.exceeded) {
        const meta = AuthManager.getRequestMeta(request);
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
        set.headers["retry-after"] = String(rate.retryAfterSec);
        return status(
          429,
          createErrorResponse(
            ErrorResponses.validationError("API key limit exceeded"),
            request.url,
          ),
        );
      }

      return {
        auth,
      };
    },
  },
});
