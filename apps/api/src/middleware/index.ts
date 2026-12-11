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

/**
 * Hooks are "scoped" so they apply to the routes of every controller that
 * uses this plugin. Without a scope Elysia keeps hooks local to the plugin
 * itself, which has no routes: the IP limit and usage recording never ran.
 */
export const authHub = new Elysia({ name: "auth-hub" })
  .use(authMacro)
  .onBeforeHandle({ as: "scoped" }, async ({ request, set }) => {
    // Callers with no client address (in-cluster, local) would all share one
    // bucket; they are still covered by the per-key and per-tenant limits.
    const ip = AuthManager.getRequestMeta(request).ip;
    if (!ip) return;
    const rate = await authRateLimiter.increment(ip);

    set.headers["x-ratelimit-limit"] = String(rate.limit);
    set.headers["x-ratelimit-remaining"] = String(rate.remaining);
    set.headers["x-ratelimit-reset"] = String(Math.floor(rate.resetAt / 1000));

    if (rate.exceeded) {
      set.status = 429;
      set.headers["retry-after"] = String(rate.retryAfterSec);
      return createErrorResponse(
        ErrorResponses.validationError("Too many requests, slow down"),
        request,
      );
    }
  })
  .derive({ as: "scoped" }, ({ request }) => ({
    requestMeta: {
      startedAt: Date.now(),
      ...AuthManager.getRequestMeta(request),
    },
  }))
  .onAfterHandle({ as: "scoped" }, (ctx) => {
    const auth = (ctx as typeof ctx & { auth?: AuthContext }).auth;
    if (!auth) return;

    const statusCode = Number(ctx.set.status ?? 200);
    void AuthRepository.safe(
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
  .onError({ as: "scoped" }, (ctx) => {
    recordFailedRequest(ctx);
  });

const recordedFailures = new WeakSet<Request>();

/**
 * Write a failed authenticated request to API usage. Called by authHub's own
 * error hook and by the app's global error handler, which answers first in
 * the full app (so authHub's hook does not run there). Each request is
 * recorded once.
 */
export function recordFailedRequest(ctx: { request: Request; error: unknown }): void {
  const typedCtx = ctx as typeof ctx & {
    auth?: AuthContext;
    requestMeta?: { startedAt: number; requestId: string; ip?: string | null; userAgent?: string | null };
  };
  const auth = typedCtx.auth;
  const meta = typedCtx.requestMeta;
  if (!auth || !meta || recordedFailures.has(ctx.request)) return;
  recordedFailures.add(ctx.request);

  const statusCode = ctx.error instanceof AppError ? ctx.error.statusCode : 500;
  const errorCode = ctx.error instanceof AppError ? ctx.error.code : null;

  void AuthRepository.safe(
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
}

export const setupMiddleware = (app: Elysia) => app.use(authHub);
