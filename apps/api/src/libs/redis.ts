import { env } from "../config/env";
import { logger } from "./logger";
import { URL } from "node:url";

export interface RedisLike {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ttl: number): Promise<number>;
  set(key: string, value: string): Promise<unknown>;
}

let redisClientPromise: Promise<RedisLike | null> | null = null;

export function getRedisConnectionOptions(options?: {
  commandTimeout?: number;
  connectTimeout?: number;
}) {
  const redisUrl = env.REDIS_URL;
  const isTls = redisUrl.startsWith("rediss://");
  const host = isTls ? new URL(redisUrl).hostname : undefined;

  return {
    url: redisUrl,
    connectTimeout: options?.connectTimeout ?? 10_000,
    ...(options?.commandTimeout
      ? {
          commandTimeout: options.commandTimeout,
        }
      : {}),
    maxRetriesPerRequest: 1,
    enableReadyCheck: false,
    lazyConnect: true,
    ...(isTls
      ? {
          tls: {
            servername: host,
          },
          family: 4,
        }
      : {}),
  };
}

export function getBullMqConnectionOptions() {
  return {
    ...getRedisConnectionOptions(),
    maxRetriesPerRequest: null as null,
  };
}

interface KVMetadata {
  expiresAt?: number;
}

/**
 * Cloudflare KV-backed Redis-like client.
 *
 * TTL is tracked via KV metadata (`expiresAt` epoch ms) alongside
 * KV's native `expirationTtl` (seconds). This lets `pttl` return
 * millisecond precision without a round-trip to a separate store.
 *
 * Note: `incr` is NOT atomic — KV has no atomic increment. For rate
 * limiting under high concurrency at a single edge node this is an
 * acceptable trade-off; the memory fallback in `rate-limit.ts` covers
 * the single-instance case.
 */
class KVRedisClient implements RedisLike {
  constructor(private readonly kv: KVNamespace) {}

  async ping(): Promise<string> {
    return "PONG";
  }

  async get(key: string): Promise<string | null> {
    return this.kv.get(key);
  }

  async incr(key: string): Promise<number> {
    const { value, metadata } = await this.kv.getWithMetadata<KVMetadata>(key);
    const count = value !== null ? parseInt(value, 10) + 1 : 1;

    const putOptions: KVNamespacePutOptions = {};
    if (metadata?.expiresAt) {
      const remainingMs = metadata.expiresAt - Date.now();
      if (remainingMs > 0) {
        putOptions.expirationTtl = Math.max(1, Math.ceil(remainingMs / 1000));
        putOptions.metadata = { expiresAt: metadata.expiresAt } satisfies KVMetadata;
      }
    }

    await this.kv.put(key, String(count), putOptions);
    return count;
  }

  async pttl(key: string): Promise<number> {
    const { metadata } = await this.kv.getWithMetadata<KVMetadata>(key);
    if (!metadata?.expiresAt) return -1;
    return Math.max(0, metadata.expiresAt - Date.now());
  }

  async pexpire(key: string, ttl: number): Promise<number> {
    const { value } = await this.kv.getWithMetadata<KVMetadata>(key);
    if (value === null) return 0;

    const expiresAt = Date.now() + ttl;
    await this.kv.put(key, value, {
      expirationTtl: Math.max(1, Math.ceil(ttl / 1000)),
      metadata: { expiresAt } satisfies KVMetadata,
    });
    return 1;
  }

  async set(key: string, value: string): Promise<unknown> {
    await this.kv.put(key, value);
    return "OK";
  }
}

async function createKVRedisClient(): Promise<RedisLike | null> {
  try {
    const { env: cfEnv } = await import(/* @vite-ignore */ "cloudflare:workers");
    const kv = (cfEnv as Record<string, unknown>).KV as KVNamespace | undefined;

    if (!kv) {
      logger.warn("KV binding 'KV' not found in CF Worker env. Add it to wrangler config.");
      return null;
    }

    return new KVRedisClient(kv);
  } catch (error) {
    logger.warn({ error }, "Failed to load cloudflare:workers KV binding");
    return null;
  }
}

async function createIoRedisClient(): Promise<RedisLike | null> {
  try {
    const { default: Redis } = await import("ioredis");
    return new Redis(
      getRedisConnectionOptions().url,
      getRedisConnectionOptions({
        commandTimeout: 2_000,
        connectTimeout: 2_000,
      }),
    ) as RedisLike;
  } catch (error) {
    logger.warn({ error }, "ioredis init failed");
    return null;
  }
}

export async function getRedisClient(): Promise<RedisLike | null> {
  if (redisClientPromise) return redisClientPromise;

  const isBun = "Bun" in globalThis;

  if (isBun) {
    // Local dev — TCP Redis via ioredis
    redisClientPromise = createIoRedisClient();
  } else {
    // Cloudflare Workers — KV binding
    redisClientPromise = createKVRedisClient();
  }

  return redisClientPromise;
}
