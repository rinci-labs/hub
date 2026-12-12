import { app } from "./app";
import { env } from "./config/env";
import { withRequestContext } from "./core/server";
import { closeDatabase } from "./db/client";
import { logger } from "./libs/logger";
import { AuthSettingsStore } from "./modules/settings/store";

// Sign-in settings shape Better Auth; load them before the first request.
await AuthSettingsStore.load();
AuthSettingsStore.startRefreshing();

const DASHBOARD_STREAM_PATH = "/api/dashboard/stream";

const server = Bun.serve({
  port: env.PORT,
  fetch: (request, bunServer) => {
    // The dashboard event stream stays open and is quiet between heartbeats;
    // Bun's default idle timeout (10 s) would cut it.
    if (request.method === "GET" && new URL(request.url).pathname === DASHBOARD_STREAM_PATH) {
      bunServer.timeout(request, 0);
    }
    return withRequestContext(request, (req) => app.handle(req));
  },
});

logger.info({ port: server.port }, "API listening");

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down API");
  try {
    AuthSettingsStore.stopRefreshing();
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
