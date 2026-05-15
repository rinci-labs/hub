import { Elysia } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { routes } from "../routes";
import { setupMiddleware } from "../middleware";
import z from "zod";

/**
 * Options for creating the server, allowing adapter injection
 * for environments like Cloudflare Workers.
 */
interface ServerOptions {
  adapter?: any;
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
    .group("/api", (api) => {
      setupMiddleware(api as unknown as Elysia);
      return api.use(routes);
    });

  return app;
}
