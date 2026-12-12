import { env } from "../config/env";
import { logger } from "./logger";
import { URL } from "node:url";

export interface RedisLike {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  incrby(key: string, increment: number): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ttl: number): Promise<number>;
  set(key: string, value: string): Promise<unknown>;
  /** Pub/sub publish (realtime signals, `libs/events.ts`). Optional so test fakes may omit it. */
  publish?(channel: string, message: string): Promise<number>;
}

let redisClientPromise: Promise<RedisLike | null> | null = null;
let redisClientOverride: RedisLike | null | undefined;

export function useRedisClientForTests(client: RedisLike | null | undefined): void {
  redisClientOverride = client;
  redisClientPromise = null;
}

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

async function createIoRedisClient(): Promise<RedisLike | null> {
  try {
    const { default: Redis } = await import("ioredis");
    const connectionOptions = getRedisConnectionOptions({
      commandTimeout: 2_000,
      connectTimeout: 2_000,
    });

    return new Redis(connectionOptions.url, connectionOptions) as RedisLike;
  } catch (error) {
    logger.warn({ error }, "ioredis init failed");
    return null;
  }
}

export async function getRedisClient(): Promise<RedisLike | null> {
  if (redisClientOverride !== undefined) return redisClientOverride;
  if (redisClientPromise) return redisClientPromise;

  redisClientPromise = createIoRedisClient();
  return redisClientPromise;
}
