import { env } from "../config/env";
import { logger } from "./logger";
import { URL } from "node:url";

export interface RedisLike {
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ttl: number): Promise<number>;
  set(key: string, value: string): Promise<unknown>;
}

let redisClientPromise: Promise<RedisLike | null> | null = null;

export function getRedisConnectionOptions() {
  const redisUrl = env.REDIS_URL;
  const isTls = redisUrl.startsWith("rediss://");
  const host = isTls ? new URL(redisUrl).hostname : undefined;

  return {
    url: redisUrl,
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

export async function getRedisClient(): Promise<RedisLike | null> {
  if (!("Bun" in globalThis)) return null;
  if (redisClientPromise) return redisClientPromise;

  redisClientPromise = (async () => {
    try {
      const { default: Redis } = await import("ioredis");
      return new Redis(
        getRedisConnectionOptions().url,
        getRedisConnectionOptions(),
      ) as RedisLike;
    } catch (error) {
      logger.warn({ error }, "Redis init failed");
      return null;
    }
  })();

  return redisClientPromise;
}
