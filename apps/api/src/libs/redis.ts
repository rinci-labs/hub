import { env } from "../config/env";
import { logger } from "./logger";
import { URL } from "node:url";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

export interface RedisLike {
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ttl: number): Promise<number>;
  set(key: string, value: string): Promise<unknown>;
}

let redisClientPromise: Promise<RedisLike | null> | null = null;
let redisClientOverride: RedisLike | null | undefined;
let redisTunnelPromise: Promise<void> | null = null;
let redisTunnelProcess: ChildProcessByStdio<null, null, Readable> | null = null;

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

export function buildCloudflaredAccessTcpArgs(input: {
  hostname: string;
  localHost: string;
  localPort: number;
}): string[] {
  return [
    "access",
    "tcp",
    "--hostname",
    input.hostname,
    "--url",
    `${input.localHost}:${input.localPort}`,
  ];
}

async function waitForTcpPort(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<void> {
  const { default: net } = await import("node:net");
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const connected = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host, port });
      socket.setTimeout(500);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("error", () => resolve(false));
    });

    if (connected) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out waiting for Redis Cloudflare Access tunnel on ${host}:${port}`,
  );
}

async function ensureRedisAccessTunnel(): Promise<void> {
  if (!env.REDIS_TUNNEL_HOSTNAME) return;
  if (redisTunnelPromise) return redisTunnelPromise;

  redisTunnelPromise = (async () => {
    const { spawn } = await import("node:child_process");
    const args = buildCloudflaredAccessTcpArgs({
      hostname: env.REDIS_TUNNEL_HOSTNAME!,
      localHost: env.REDIS_TUNNEL_LOCAL_HOST,
      localPort: env.REDIS_TUNNEL_LOCAL_PORT,
    });

    const tunnelProcess = spawn("cloudflared", args, {
      env: process.env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    redisTunnelProcess = tunnelProcess;

    tunnelProcess.once("exit", (code, signal) => {
      logger.warn({ code, signal }, "Redis Cloudflare Access tunnel exited");
      redisTunnelProcess = null;
      redisTunnelPromise = null;
      redisClientPromise = null;
    });
    tunnelProcess.once("error", (error) => {
      logger.warn({ error }, "Redis Cloudflare Access tunnel failed");
    });
    tunnelProcess.stderr.on("data", (chunk: Buffer) => {
      const message = chunk.toString().trim();
      if (message) {
        logger.debug({ message }, "Redis Cloudflare Access tunnel stderr");
      }
    });

    logger.info(
      {
        hostname: env.REDIS_TUNNEL_HOSTNAME,
        localHost: env.REDIS_TUNNEL_LOCAL_HOST,
        localPort: env.REDIS_TUNNEL_LOCAL_PORT,
      },
      "Starting Redis Cloudflare Access tunnel",
    );

    await waitForTcpPort(
      env.REDIS_TUNNEL_LOCAL_HOST,
      env.REDIS_TUNNEL_LOCAL_PORT,
      10_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  })();

  return redisTunnelPromise;
}

async function createIoRedisClient(): Promise<RedisLike | null> {
  try {
    await ensureRedisAccessTunnel();
    const { default: Redis } = await import("ioredis");
    const timeoutMs = env.REDIS_TUNNEL_HOSTNAME ? 10_000 : 2_000;
    const connectionOptions = getRedisConnectionOptions({
      commandTimeout: timeoutMs,
      connectTimeout: timeoutMs,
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
