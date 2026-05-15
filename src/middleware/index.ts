import { Elysia } from "elysia";
import { env } from "../config/env";

export const setupMiddleware = (app: Elysia) => {
  return app.onBeforeHandle(({ request, set }) => {
    const authHeader = request.headers.get("Authorization");
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    
    const serviceKey = env.SERVICE_KEY;

    if (!token || token !== serviceKey) {
      set.status = 401;
      return { error: "unauthorized" };
    }
  });
};
