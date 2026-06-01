import { logger } from "./logger";
import { getRedisClient } from "./redis";

export interface RateLimitState {
  count: number;
  resetAt: number;
}

export interface RateLimitResult extends RateLimitState {
  limit: number;
  remaining: number;
  retryAfterSec: number;
  exceeded: boolean;
}

interface RateLimiterOptions {
  keyPrefix?: string;
  limit: number;
  windowMs: number;
}

class MemoryRateLimitStore {
  private readonly counters = new Map<string, RateLimitState>();

  increment(key: string, now: number, windowMs: number): RateLimitState {
    const current = this.counters.get(key);
    if (!current || now > current.resetAt) {
      const next = { count: 1, resetAt: now + windowMs };
      this.counters.set(key, next);
      return next;
    }

    current.count += 1;
    return current;
  }
}

class RedisRateLimitStore {
  async increment(key: string, now: number, windowMs: number): Promise<RateLimitState | null> {
    const client = await getRedisClient();
    if (!client) return null;

    try {
      const count = await client.incr(key);
      const ttl = await client.pttl(key);

      if (ttl < 0) {
        await client.pexpire(key, windowMs);
        return { count, resetAt: now + windowMs };
      }

      return { count, resetAt: now + ttl };
    } catch (error) {
      logger.warn({ error }, "Redis rate-limit error, using memory fallback");
      return null;
    }
  }
}

export class RateLimiter {
  private readonly keyPrefix: string;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly memoryStore = new MemoryRateLimitStore();
  private readonly redisStore = new RedisRateLimitStore();

  constructor(options: RateLimiterOptions) {
    this.keyPrefix = options.keyPrefix ?? "rate";
    this.limit = options.limit;
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<RateLimitResult> {
    const now = Date.now();
    const fullKey = `${this.keyPrefix}:${key}`;
    const state =
      (await this.redisStore.increment(fullKey, now, this.windowMs)) ??
      this.memoryStore.increment(fullKey, now, this.windowMs);

    return this.toResult(state, now);
  }

  private toResult(state: RateLimitState, now: number): RateLimitResult {
    const remaining = Math.max(0, this.limit - state.count);
    return {
      ...state,
      limit: this.limit,
      remaining,
      retryAfterSec: Math.max(1, Math.ceil((state.resetAt - now) / 1000)),
      exceeded: state.count > this.limit,
    };
  }
}
