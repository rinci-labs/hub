import { Elysia } from "elysia";
import type { ElysiaAdapter } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { routes } from "../routes";
import { createErrorResponse, AppError, ErrorResponses } from "../libs/errors";
import { AuthRepository } from "../modules/auth/repository";
import { AuthManager } from "../modules/auth/service";
import z from "zod";

/**
 * Options for creating the server, allowing adapter injection
 * for environments like Cloudflare Workers.
 */
interface ServerOptions {
  adapter?: ElysiaAdapter;
}

export function createServer(opts: ServerOptions = {}) {
  const app = new Elysia({ adapter: opts.adapter })
    .use(
      openapi({
        mapJsonSchema: { zod: z.toJSONSchema },
        documentation: {
          info: { title: "@rinci/hub", version: "1.0.0" },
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
    .onError(({ code, error, set, request }) => {
      if (code === "VALIDATION") {
        set.status = 400;
        return createErrorResponse(
          ErrorResponses.validationError(error.message || "Validation failed"),
          request.url,
        );
      }

      if (code === "NOT_FOUND") {
        set.status = 404;
        return createErrorResponse(
          ErrorResponses.notFound("Route"),
          request.url,
        );
      }

      set.status = error instanceof AppError ? error.statusCode : 500;

      const requestId = AuthManager.getRequestId(request);
      const logLevel = (error instanceof AppError && error.statusCode < 500) ? "warn" : "error";
      void AuthRepository.safe(
        AuthRepository.recordLog({
          level: logLevel,
          message: error instanceof Error ? error.message : "Unhandled error",
          requestId,
          path: new URL(request.url).pathname,
          metadata: {
            code,
            statusCode: set.status,
            stack: error instanceof Error ? error.stack : undefined,
          },
        }),
        undefined,
      );

      const errorResponse = createErrorResponse(error, request.url);
      return errorResponse;
    })
    .get(
      "/",
      () => {
        return {
          name: "@rinci/hub",
          status: "healthy",
        };
      },
      { detail: { summary: "Public health check" } },
    )
    .get("/favicon.ico", () => new Response(null, { status: 204 }), {
      detail: { hide: true },
    })
    .group("/api", (api) => {
      return api.use(routes);
    });

  return app;
}
