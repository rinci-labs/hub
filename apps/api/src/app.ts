import { createServer } from "./core/server";

export const app = createServer().compile();
export type App = typeof app;
