import { logger } from "./logger";
import { getRedisClient, getRedisConnectionOptions } from "./redis";

/**
 * Realtime change signals for the dashboard.
 *
 * The API and the worker publish a small message on Redis pub/sub whenever
 * they record an email event, a log line, usage or a workflow run change.
 * The API's dashboard stream (`GET /api/dashboard/stream`) subscribes per
 * tenant and forwards the signals to connected browsers, which then refetch
 * from the normal endpoints. A signal never carries content or secrets.
 */

export const TENANT_EVENT_TYPES = ["email", "log", "usage", "workflow"] as const;
export type TenantEventType = (typeof TENANT_EVENT_TYPES)[number];

export interface TenantEvent {
  v: 1;
  type: TenantEventType;
  tenantId: string;
  userId?: string;
  id?: string;
  status?: string;
  at: string;
}

export interface TenantEventInput {
  type: TenantEventType;
  tenantId?: string | null;
  userId?: string | null;
  id?: string | null;
  status?: string | null;
}

const CHANNEL_PREFIX = "hub:events:";

export function tenantEventChannel(tenantId: string): string {
  return `${CHANNEL_PREFIX}${tenantId}`;
}

/** The signal for `input`, or null when it has no tenant (nobody to tell). */
export function buildTenantEvent(input: TenantEventInput, now = new Date()): TenantEvent | null {
  if (!input.tenantId) return null;
  return {
    v: 1,
    type: input.type,
    tenantId: input.tenantId,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.id ? { id: input.id } : {}),
    ...(input.status ? { status: input.status } : {}),
    at: now.toISOString(),
  };
}

/** Parse a message read from a tenant channel; null when it is not a valid signal. */
export function parseTenantEvent(raw: string, expectedTenantId?: string): TenantEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  if (event.v !== 1) return null;
  if (!TENANT_EVENT_TYPES.includes(event.type as TenantEventType)) return null;
  if (typeof event.tenantId !== "string" || !event.tenantId) return null;
  if (expectedTenantId && event.tenantId !== expectedTenantId) return null;
  const optional = (key: string) => (typeof event[key] === "string" && event[key] ? (event[key] as string) : undefined);
  const userId = optional("userId");
  const id = optional("id");
  const status = optional("status");
  return {
    v: 1,
    type: event.type as TenantEventType,
    tenantId: event.tenantId,
    ...(userId ? { userId } : {}),
    ...(id ? { id } : {}),
    ...(status ? { status } : {}),
    at: optional("at") ?? new Date().toISOString(),
  };
}

// ------------------------------------------------------------------ publish

let usageThrottleMs = 1_000;

interface ThrottleState {
  lastAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  pending: TenantEventInput | null;
}

/** Usage is recorded on every request; send at most one usage signal per tenant and user per window. */
const usageThrottle = new Map<string, ThrottleState>();

async function send(event: TenantEvent): Promise<void> {
  const client = await getRedisClient();
  if (!client?.publish) return;
  await client.publish(tenantEventChannel(event.tenantId), JSON.stringify(event));
}

function sendNow(input: TenantEventInput): void {
  const event = buildTenantEvent(input);
  if (!event) return;
  send(event).catch((error: unknown) => {
    logger.debug({ err: error, type: event.type }, "Realtime event publish failed");
  });
}

function pruneThrottle(now: number): void {
  if (usageThrottle.size < 10_000) return;
  for (const [key, state] of usageThrottle) {
    if (!state.timer && now - state.lastAt > usageThrottleMs) usageThrottle.delete(key);
  }
}

function sendThrottled(input: TenantEventInput): void {
  const key = `${input.tenantId}:${input.userId ?? ""}`;
  const now = Date.now();
  const state = usageThrottle.get(key);
  if (!state) {
    pruneThrottle(now);
    usageThrottle.set(key, { lastAt: now, timer: null, pending: null });
    sendNow(input);
    return;
  }
  if (state.timer) {
    // A trailing signal is already scheduled: it will cover this one too.
    state.pending = input;
    return;
  }
  const elapsed = now - state.lastAt;
  if (elapsed >= usageThrottleMs) {
    state.lastAt = now;
    sendNow(input);
    return;
  }
  // Inside the window: send one trailing signal at its end, so the last
  // change is never lost.
  state.pending = input;
  state.timer = setTimeout(() => {
    state.timer = null;
    state.lastAt = Date.now();
    const pending = state.pending;
    state.pending = null;
    if (pending) sendNow(pending);
  }, usageThrottleMs - elapsed);
  (state.timer as { unref?: () => void }).unref?.();
}

/**
 * Publish a change signal for a tenant. Fire and forget: never throws, never
 * waits for Redis, and does nothing when Redis is not configured or the
 * event has no tenant. Usage signals are coalesced per tenant and user.
 */
export function publishTenantEvent(input: TenantEventInput): void {
  try {
    if (!input.tenantId) return;
    if (input.type === "usage") sendThrottled(input);
    else sendNow(input);
  } catch (error) {
    logger.debug({ err: error, type: input.type }, "Realtime event publish failed");
  }
}

// ---------------------------------------------------------------- subscribe

/** The part of an ioredis subscriber connection the hub uses. */
export interface RedisSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  disconnect?(): void;
}

export type TenantEventListener = (event: TenantEvent) => void;

export class TenantEventsUnavailableError extends Error {
  constructor(message = "Realtime events are not available") {
    super(message);
    this.name = "TenantEventsUnavailableError";
  }
}

type SubscriberFactory = () => Promise<RedisSubscriberLike | null>;
let subscriberFactoryOverride: SubscriberFactory | undefined;

async function createIoRedisSubscriber(): Promise<RedisSubscriberLike | null> {
  // Same rule as the shared client: no client means Redis is not usable here.
  if (!(await getRedisClient())) return null;
  try {
    const { default: Redis } = await import("ioredis");
    const options = getRedisConnectionOptions({ connectTimeout: 5_000 });
    // A connection in subscriber mode cannot run other commands, so the hub
    // keeps its own. ioredis re-subscribes after a reconnect.
    const client = new Redis(options.url, options);
    client.on("error", (error: unknown) => {
      logger.debug({ err: error }, "Realtime subscriber connection error");
    });
    return client as unknown as RedisSubscriberLike;
  } catch (error) {
    logger.warn({ err: error }, "Realtime subscriber init failed");
    return null;
  }
}

/**
 * One Redis subscriber connection per process, shared by every open stream.
 * A tenant channel is subscribed while at least one listener wants it.
 */
class TenantEventHub {
  private subscriber: Promise<RedisSubscriberLike | null> | null = null;
  private readonly listeners = new Map<string, Set<TenantEventListener>>();
  private readonly subscribing = new Map<string, Promise<unknown>>();

  reset(): void {
    this.subscriber = null;
    this.listeners.clear();
    this.subscribing.clear();
  }

  listenerCount(tenantId?: string): number {
    if (tenantId) return this.listeners.get(tenantId)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  private getSubscriber(): Promise<RedisSubscriberLike | null> {
    if (!this.subscriber) {
      const factory = subscriberFactoryOverride ?? createIoRedisSubscriber;
      const pending = factory().then((client) => {
        client?.on("message", (channel, message) => this.dispatch(channel, message));
        return client;
      });
      this.subscriber = pending;
      // Try again next time instead of caching a failure.
      pending.then(
        (client) => {
          if (!client && this.subscriber === pending) this.subscriber = null;
        },
        () => {
          if (this.subscriber === pending) this.subscriber = null;
        },
      );
    }
    return this.subscriber;
  }

  /** Whether a subscriber connection can be created (Redis configured). */
  async available(): Promise<boolean> {
    try {
      return Boolean(await this.getSubscriber());
    } catch {
      return false;
    }
  }

  private dispatch(channel: string, message: string): void {
    if (!channel.startsWith(CHANNEL_PREFIX)) return;
    const tenantId = channel.slice(CHANNEL_PREFIX.length);
    const listeners = this.listeners.get(tenantId);
    if (!listeners?.size) return;
    const event = parseTenantEvent(message, tenantId);
    if (!event) return;
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        logger.debug({ err: error }, "Realtime listener failed");
      }
    }
  }

  /**
   * Listen to one tenant's signals. Resolves to an unsubscribe function once
   * the channel is subscribed; rejects with TenantEventsUnavailableError when
   * Redis is not configured or the subscription fails.
   */
  async subscribe(tenantId: string, listener: TenantEventListener): Promise<() => void> {
    let subscriber: RedisSubscriberLike | null;
    try {
      subscriber = await this.getSubscriber();
    } catch (error) {
      logger.debug({ err: error }, "Realtime subscriber unavailable");
      subscriber = null;
    }
    if (!subscriber) throw new TenantEventsUnavailableError();

    let set = this.listeners.get(tenantId);
    if (!set) {
      set = new Set();
      this.listeners.set(tenantId, set);
    }
    set.add(listener);

    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      const current = this.listeners.get(tenantId);
      if (!current) return;
      current.delete(listener);
      if (current.size > 0) return;
      this.listeners.delete(tenantId);
      this.subscribing.delete(tenantId);
      subscriber.unsubscribe(tenantEventChannel(tenantId)).catch((error: unknown) => {
        logger.debug({ err: error }, "Realtime unsubscribe failed");
      });
    };

    let subscribing = this.subscribing.get(tenantId);
    if (!subscribing) {
      subscribing = subscriber.subscribe(tenantEventChannel(tenantId));
      this.subscribing.set(tenantId, subscribing);
    }
    try {
      await subscribing;
    } catch (error) {
      if (this.subscribing.get(tenantId) === subscribing) this.subscribing.delete(tenantId);
      remove();
      logger.debug({ err: error }, "Realtime subscribe failed");
      throw new TenantEventsUnavailableError();
    }
    return remove;
  }
}

export const tenantEventHub = new TenantEventHub();

// -------------------------------------------------------------------- tests

/** Replace the subscriber connection (undefined restores ioredis) and clear state. */
export function useEventSubscriberForTests(factory: SubscriberFactory | undefined): void {
  subscriberFactoryOverride = factory;
  tenantEventHub.reset();
}

/** Reset the usage throttle; `throttleMs` changes the window (default 1000). */
export function resetTenantEventsForTests(options: { usageThrottleMs?: number } = {}): void {
  for (const state of usageThrottle.values()) {
    if (state.timer) clearTimeout(state.timer);
  }
  usageThrottle.clear();
  usageThrottleMs = options.usageThrottleMs ?? 1_000;
}
