import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { createServer } from "./core/server";

const isBun = "Bun" in globalThis;

export const app = createServer({ adapter: isBun ? undefined : CloudflareAdapter }).compile();
export type App = typeof app;
