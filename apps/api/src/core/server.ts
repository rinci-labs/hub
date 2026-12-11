import { Elysia } from "elysia";
import type { ElysiaAdapter } from "elysia";
import { cors } from "@elysiajs/cors";
import { openapi } from "@elysiajs/openapi";
import { routes } from "../routes";
import { recordFailedRequest } from "../middleware";
import { createErrorResponse, AppError, ErrorResponses } from "../libs/errors";
import { AuthRepository } from "../modules/auth/repository";
import { AuthManager, TENANT_HEADER } from "../modules/auth/service";
import { getDatabase, pingDatabase, resetDatabase } from "../db/client";
import { getRedisClient } from "../libs/redis";
import { getContext, newRequestId, runWithContext, sanitizeRequestId } from "../libs/context";
import { logger } from "../libs/logger";
import { AUTH_BASE_PATH, getAuth, isIdentityRoute } from "../libs/auth";
import { env } from "../config/env";
import z from "zod";

const QUIET_PATHS = new Set(["/", "/health", "/live", "/favicon.ico"]);
const requestStartedAt = new WeakMap<Request, number>();

/**
 * Run one HTTP request inside a logging context: every log line written while
 * handling it carries the request id (and, once authenticated, tenant/user).
 */
export function withRequestContext(request: Request, handle: (request: Request) => Response | Promise<Response>) {
  const url = new URL(request.url);
  return runWithContext(
    {
      requestId: sanitizeRequestId(request.headers.get("x-request-id")) ?? newRequestId(),
      method: request.method,
      path: url.pathname,
    },
    () => handle(request),
  );
}

/**
 * Options for creating the server, allowing adapter injection
 * for mounted sub-apps and generated clients.
 */
interface ServerOptions {
  adapter?: ElysiaAdapter;
}

type HealthCheck = {
  status: "healthy" | "unhealthy" | "skipped";
  latencyMs: number;
  error?: string;
};

const dashboardOrigins = [
  /^http:\/\/(127\.0\.0\.1|localhost):517[3-9]$/,
  "https://in.rin.ci",
  "https://hub.rin.ci",
  /^https:\/\/([a-z0-9-]+\.)?rinci-hub\.pages\.dev$/,
];

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`Timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

async function checkDatabase(): Promise<HealthCheck> {
  const startedAt = Date.now();

  try {
    if (!getDatabase()) throw new Error("No database configured");

    await withTimeout(pingDatabase(), 2_000);
    return { status: "healthy", latencyMs: Date.now() - startedAt };
  } catch (error) {
    // Reset cached client — likely stale TCP connection. Next request reconnects fresh.
    resetDatabase();
    return {
      status: "unhealthy",
      latencyMs: Date.now() - startedAt,
      error: errorMessage(error),
    };
  }
}

async function checkRedis(): Promise<HealthCheck> {
  const startedAt = Date.now();

  try {
    const redis = await getRedisClient();
    if (!redis) throw new Error("No Redis client configured");

    await withTimeout(redis.ping(), 2_000);
    return { status: "healthy", latencyMs: Date.now() - startedAt };
  } catch (error) {
    return {
      status: "unhealthy",
      latencyMs: Date.now() - startedAt,
      error: errorMessage(error),
    };
  }
}

export function createServer(opts: ServerOptions = {}) {
  const healthHandler = async ({ set }: { set: Record<string, unknown> }) => {
    const [database, redis] = await Promise.all([
      checkDatabase(),
      checkRedis(),
    ]);
    const status =
      database.status === "healthy" && redis.status !== "unhealthy"
        ? "healthy"
        : "unhealthy";

    if (status === "unhealthy") set.status = 503;

    return {
      name: "@rinci/hub",
      status,
      checks: {
        database,
        redis,
      },
    };
  };

  const app = new Elysia({ adapter: opts.adapter })
    .onRequest(({ request, set }) => {
      requestStartedAt.set(request, performance.now());
      set.headers["x-request-id"] = AuthManager.getRequestId(request);
    })
    .onAfterResponse(({ request, set }) => {
      const startedAt = requestStartedAt.get(request);
      const path = new URL(request.url).pathname;
      const statusCode = Number(set.status ?? 200);
      const fields = {
        method: request.method,
        path,
        statusCode,
        durationMs: startedAt === undefined ? undefined : Math.round(performance.now() - startedAt),
      };
      if (statusCode >= 500) logger.error(fields, "Request completed");
      else if (QUIET_PATHS.has(path)) logger.debug(fields, "Request completed");
      else logger.info(fields, "Request completed");
    })
    .use(
      openapi({
        mapJsonSchema: { zod: z.toJSONSchema },
        documentation: {
          info: { title: `${env.APP_NAME} API`, version: "1.0.0" },
          components: {
            securitySchemes: {
              BearerAuth: { type: "http", scheme: "bearer" },
            },
          },
        },
      }),
    )
    .onAfterHandle(({ set }) => {
      set.headers["x-content-type-options"] = "nosniff";
      set.headers["x-frame-options"] = "DENY";
      set.headers["referrer-policy"] = "no-referrer";
      set.headers["permissions-policy"] =
        "geolocation=(), microphone=(), camera=()";
      set.headers["cache-control"] = "no-store";
    })
    .onError((ctx) => {
      const { code, error, set, request } = ctx;
      // This handler answers before authHub's own error hook can run, so it
      // records the failed request in API usage itself.
      recordFailedRequest(ctx);
      if (code === "PARSE") {
        set.status = 400;
        return createErrorResponse(ErrorResponses.validationError("The request body is not valid JSON"), request);
      }

      if (code === "VALIDATION") {
        set.status = 400;
        return createErrorResponse(
          ErrorResponses.validationError(error.message || "Validation failed"),
          request,
        );
      }

      // Elysia reports an AppError's own `code` here, so "NOT_FOUND" can also be
      // a handler's 404 (e.g. "Workflow not found"); keep that message.
      if (code === "NOT_FOUND" && !(error instanceof AppError)) {
        set.status = 404;
        return createErrorResponse(
          ErrorResponses.notFound("Route"),
          request,
        );
      }

      set.status = error instanceof AppError ? error.statusCode : 500;
      const statusCode = Number(set.status);
      const path = new URL(request.url).pathname;
      const level = statusCode >= 500 ? "error" : "warn";
      const appError = error instanceof AppError ? error : undefined;

      logger[level](
        {
          err: error,
          code: appError?.code ?? code,
          statusCode,
        },
        appError ? appError.message : "Unhandled error",
      );

      // 5xx errors are persisted for the dashboard; 4xx are client mistakes and
      // already visible in usage events.
      if (statusCode >= 500 && env.LOG_TO_DATABASE) {
        const context = getContext();
        void AuthRepository.safe(
          AuthRepository.recordLog({
            level,
            message: error instanceof Error ? error.message : "Unhandled error",
            requestId: AuthManager.getRequestId(request),
            tenantId: context?.tenantId,
            userId: context?.userId,
            path,
            metadata: {
              code: appError?.code ?? code,
              statusCode,
              stack: error instanceof Error ? error.stack : undefined,
            },
          }),
          undefined,
        );
      }

      return createErrorResponse(error, request);
    })
    .get(
      "/",
      healthHandler,
      { detail: { summary: "Public health check" } },
    )
    .get(
      "/health",
      healthHandler,
      { detail: { summary: "Public health check" } },
    )
    .get(
      "/live",
      () => ({
        name: "@rinci/hub",
        status: "healthy",
      }),
      { detail: { summary: "Kubernetes liveness check" } },
    )
    .get("/favicon.ico", () => new Response(null, { status: 204 }), {
      detail: { hide: true },
    })
    .use(cors({
      // Dashboard origins: the built-in list plus AUTH_TRUSTED_ORIGINS.
      origin: [...dashboardOrigins, ...env.AUTH_TRUSTED_ORIGINS],
      credentials: true,
      allowedHeaders: ["authorization", "content-type", "idempotency-key", "x-idempotency-key", "x-request-id", TENANT_HEADER],
      exposeHeaders: ["x-request-id", "retry-after"],
    }))
    // Better Auth: sign-in, sessions, email verification, invitations.
    // Only the identity routes are exposed; see libs/auth.ts.
    .all(
      `${AUTH_BASE_PATH}/*`,
      ({ request, set }) => {
        if (!isIdentityRoute(new URL(request.url).pathname)) {
          set.status = 404;
          return createErrorResponse(ErrorResponses.notFound("Route"), request);
        }
        return getAuth().handler(request);
      },
      { parse: "none", detail: { hide: true } },
    )
    .group("/api", (api) => {
      return api.use(routes);
    });

  return app;
}
