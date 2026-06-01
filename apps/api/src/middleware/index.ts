import { Elysia } from "elysia";
import { AuthRepository } from "../modules/auth/repository";
import { AuthManager } from "../modules/auth/service";
import { AppError, ErrorResponses, createErrorResponse } from "../libs/errors";
import { RateLimiter } from "../libs/rate-limit";
import { authMacro } from "./auth-macro";
import type { AuthContext } from "../modules/auth/types";

const authRateLimiter = new RateLimiter({
  keyPrefix: "auth",
  limit: 120,
  windowMs: 60_000,
});

function getPath(request: Request): string {
  return new URL(request.url).pathname;
}

export const authHub = new Elysia({ name: "auth-hub" })
  .use(authMacro)
  .onBeforeHandle(async ({ request, set }) => {
    const ip = AuthManager.getRequestMeta(request).ip ?? "unknown";
    const rate = await authRateLimiter.increment(ip);

    set.headers["x-ratelimit-limit"] = String(rate.limit);
    set.headers["x-ratelimit-remaining"] = String(rate.remaining);
    set.headers["x-ratelimit-reset"] = String(Math.floor(rate.resetAt / 1000));

    if (rate.exceeded) {
      set.status = 429;
      set.headers["retry-after"] = String(rate.retryAfterSec);
      return createErrorResponse(
        ErrorResponses.validationError("Too many requests, slow down"),
        request.url,
      );
    }
  })
  .derive(({ request }) => ({
    requestMeta: {
      startedAt: Date.now(),
      ...AuthManager.getRequestMeta(request),
    },
  }))
  .onAfterHandle(async (ctx) => {
    const auth = (ctx as typeof ctx & { auth?: AuthContext }).auth;
    if (!auth) return;

    const statusCode = Number(ctx.set.status ?? 200);
    await AuthRepository.safe(
      AuthRepository.recordUsage({
        auth,
        requestId: ctx.requestMeta.requestId,
        method: ctx.request.method,
        path: getPath(ctx.request),
        statusCode,
        durationMs: Date.now() - ctx.requestMeta.startedAt,
        ip: ctx.requestMeta.ip,
        userAgent: ctx.requestMeta.userAgent,
        errorCode: statusCode >= 400 ? "HTTP_ERROR" : null,
      }),
      undefined,
    );
  })
  .onError(async (ctx) => {
    const typedCtx = ctx as typeof ctx & {
      auth?: AuthContext;
      requestMeta?: { startedAt: number; requestId: string; ip?: string | null; userAgent?: string | null };
    };
    const auth = typedCtx.auth;
    const meta = typedCtx.requestMeta;
    if (!auth || !meta) return;

    const statusCode = ctx.error instanceof AppError ? ctx.error.statusCode : 500;
    const errorCode = ctx.error instanceof AppError ? ctx.error.code : null;

    await AuthRepository.safe(
      AuthRepository.recordUsage({
        auth,
        requestId: meta.requestId,
        method: ctx.request.method,
        path: getPath(ctx.request),
        statusCode,
        durationMs: Date.now() - meta.startedAt,
        ip: meta.ip,
        userAgent: meta.userAgent,
        errorCode,
      }),
      undefined,
    );
  });

export const setupMiddleware = (app: Elysia) => app.use(authHub);
