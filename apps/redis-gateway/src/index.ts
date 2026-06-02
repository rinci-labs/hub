import { loadConfig } from "./config.ts";
import { ClusterPool } from "./pool.ts";
import { AccountStore } from "./auth.ts";
import { handleRequest } from "./routes.ts";

const config = loadConfig();
const pool = new ClusterPool(config.clusters);
const accounts = new AccountStore(config.accounts);

console.log(
  `redis-gateway listening on :${config.port} | clusters=[${config.clusters.map((c) => c.id).join(",")}] accounts=[${config.accounts.map((a) => `${a.id}→[${a.clusters.join(",")}]`).join(",")}]`,
);

Bun.serve({
  port: config.port,
  fetch(req) {
    return handleRequest(req, { pool, accounts });
  },
});
