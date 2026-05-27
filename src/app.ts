import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { createServer } from "./core/server";

const isBun = "Bun" in globalThis;

// .compile() uses `new Function()` internally — blocked by CF Workers V8 sandbox.
// Skip it on CF Workers; Elysia works without it (compile is an optimization only).
const server = createServer({ adapter: isBun ? undefined : CloudflareAdapter });
export const app = isBun ? server.compile() : server;
export type App = typeof app;
