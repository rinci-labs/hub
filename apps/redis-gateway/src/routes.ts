import { z } from "zod";
import type { ClusterPool } from "./pool.ts";
import type { AccountStore } from "./auth.ts";
import type { Account } from "./config.ts";
import { withPrefix, withoutPrefix } from "./prefix.ts";

export interface RouteContext {
  pool: ClusterPool;
  accounts: AccountStore;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SetBodySchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  ttl: z.coerce.number().int().positive().optional(),
});

const KeyBodySchema = z.object({
  key: z.string().min(1),
});

const ExpireBodySchema = z.object({
  key: z.string().min(1),
  ttl: z.coerce.number().int().positive(),
});

const MGetBodySchema = z.object({
  keys: z.array(z.string().min(1)).min(1),
});

async function handleClusterOp(
  req: Request,
  url: URL,
  account: Account,
  clusterId: string,
  op: string,
  ctx: RouteContext,
): Promise<Response> {
  const redis = ctx.pool.get(clusterId);
  if (!redis) return json({ error: "Cluster not found" }, 404);

  if (req.method === "GET" && op === "get") {
    const key = url.searchParams.get("key");
    if (!key) return json({ error: "Missing key" }, 400);
    const value = await redis.get(withPrefix(account.prefix, key));
    return json({ key, value });
  }

  if (req.method === "GET" && op === "keys") {
    const pattern = url.searchParams.get("pattern") ?? "*";
    const keys = await redis.keys(withPrefix(account.prefix, pattern));
    return json({ keys: keys.map((k) => withoutPrefix(account.prefix, k)) });
  }

  if (req.method === "POST" && op === "set") {
    const body = SetBodySchema.parse(await req.json());
    if (body.ttl) {
      await redis.set(withPrefix(account.prefix, body.key), body.value, "EX", body.ttl);
    } else {
      await redis.set(withPrefix(account.prefix, body.key), body.value);
    }
    return json({ ok: true });
  }

  if (req.method === "POST" && op === "mget") {
    const body = MGetBodySchema.parse(await req.json());
    const values = await redis.mget(body.keys.map((k) => withPrefix(account.prefix, k)));
    return json({
      entries: body.keys.map((k, i) => ({ key: k, value: values[i] ?? null })),
    });
  }

  if (req.method === "POST" && op === "del") {
    const body = KeyBodySchema.parse(await req.json());
    const deleted = await redis.del(withPrefix(account.prefix, body.key));
    return json({ ok: true, deleted });
  }

  if (req.method === "POST" && op === "incr") {
    const body = KeyBodySchema.parse(await req.json());
    const value = await redis.incr(withPrefix(account.prefix, body.key));
    return json({ ok: true, value });
  }

  if (req.method === "POST" && op === "expire") {
    const body = ExpireBodySchema.parse(await req.json());
    await redis.expire(withPrefix(account.prefix, body.key), body.ttl);
    return json({ ok: true });
  }

  return json({ error: "Unknown operation" }, 404);
}

export async function handleRequest(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const { pathname } = url;
  const method = req.method;

  if (method === "GET" && pathname === "/health") {
    const clusters = await ctx.pool.healthCheck();
    const allOk = Object.values(clusters).every((s) => s === "ok");
    return json({ status: allOk ? "ok" : "degraded", clusters }, allOk ? 200 : 503);
  }

  const account = ctx.accounts.fromBearer(req.headers.get("authorization"));
  if (!account) return json({ error: "Unauthorized" }, 401);

  const parts = pathname.slice(1).split("/");
  if (parts.length !== 2) return json({ error: "Not found" }, 404);

  const [clusterId, op] = parts as [string, string];

  if (!account.clusters.includes(clusterId)) {
    return json({ error: "Forbidden" }, 403);
  }

  try {
    return await handleClusterOp(req, url, account, clusterId, op, ctx);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return json({ error: "Validation error", issues: err.issues }, 400);
    }
    console.error("Redis gateway error", err);
    return json({ error: "Internal error" }, 500);
  }
}
