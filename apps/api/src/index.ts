import { app } from "./app";
import { env } from "./config/env";
import { withRequestContext } from "./core/server";
import { closeDatabase } from "./db/client";
import { logger } from "./libs/logger";

const server = Bun.serve({
  port: env.PORT,
  fetch: (request) => withRequestContext(request, (req) => app.handle(req)),
});

logger.info({ port: server.port }, "API listening");

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down API");
  try {
    await server.stop();
    await closeDatabase();
  } catch (error) {
    logger.error({ err: error }, "Error during shutdown");
  } finally {
    process.exit(0);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (reason) => logger.error({ err: reason }, "Unhandled promise rejection"));
