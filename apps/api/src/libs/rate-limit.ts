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

  private live(key: string, now: number): RateLimitState | undefined {
    const current = this.counters.get(key);
    if (current && now > current.resetAt) {
      this.counters.delete(key);
      return undefined;
    }
    return current;
  }

  increment(key: string, now: number, windowMs: number, amount: number): RateLimitState {
    const current = this.live(key, now);
    if (!current) {
      const next = { count: amount, resetAt: now + windowMs };
      this.counters.set(key, next);
      return next;
    }
    current.count += amount;
    return current;
  }

  peek(key: string, now: number, windowMs: number): RateLimitState {
    return this.live(key, now) ?? { count: 0, resetAt: now + windowMs };
  }
}

class RedisRateLimitStore {
  async increment(
    key: string,
    now: number,
    windowMs: number,
    amount: number,
  ): Promise<RateLimitState | null> {
    const client = await getRedisClient();
    if (!client) return null;

    try {
      const count = amount === 1 ? await client.incr(key) : await client.incrby(key, amount);
      const ttl = await client.pttl(key);

      if (ttl < 0) {
        await client.pexpire(key, windowMs);
        return { count, resetAt: now + windowMs };
      }

      return { count, resetAt: now + ttl };
    } catch (error) {
      logger.warn({ err: error }, "Redis rate-limit error, using memory fallback");
      return null;
    }
  }

  async peek(key: string, now: number, windowMs: number): Promise<RateLimitState | null> {
    const client = await getRedisClient();
    if (!client) return null;
    try {
      const [value, ttl] = await Promise.all([client.get(key), client.pttl(key)]);
      return { count: Number(value ?? 0), resetAt: now + (ttl > 0 ? ttl : windowMs) };
    } catch (error) {
      logger.warn({ err: error }, "Redis rate-limit error, using memory fallback");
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

  /** Count one hit for `key`. `limit` overrides the default (e.g. per-tenant budgets). */
  increment(key: string, limit = this.limit): Promise<RateLimitResult> {
    return this.incrementBy(key, 1, limit);
  }

  /** Count `amount` units (e.g. tokens) for `key`. */
  async incrementBy(key: string, amount: number, limit = this.limit): Promise<RateLimitResult> {
    const now = Date.now();
    const fullKey = `${this.keyPrefix}:${key}`;
    const units = Math.max(0, Math.floor(amount));
    const state =
      (await this.redisStore.increment(fullKey, now, this.windowMs, units)) ??
      this.memoryStore.increment(fullKey, now, this.windowMs, units);

    return this.toResult(state, now, limit);
  }

  /** Current usage without counting anything; `exceeded` is true once the budget is used up. */
  async peek(key: string, limit = this.limit): Promise<RateLimitResult> {
    const now = Date.now();
    const fullKey = `${this.keyPrefix}:${key}`;
    const state =
      (await this.redisStore.peek(fullKey, now, this.windowMs)) ??
      this.memoryStore.peek(fullKey, now, this.windowMs);
    const result = this.toResult(state, now, limit);
    return { ...result, exceeded: state.count >= limit };
  }

  private toResult(state: RateLimitState, now: number, limit: number): RateLimitResult {
    const remaining = Math.max(0, limit - state.count);
    return {
      ...state,
      limit,
      remaining,
      retryAfterSec: Math.max(1, Math.ceil((state.resetAt - now) / 1000)),
      exceeded: state.count > limit,
    };
  }
}
