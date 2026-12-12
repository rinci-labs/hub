import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  buildTenantEvent,
  parseTenantEvent,
  publishTenantEvent,
  resetTenantEventsForTests,
  tenantEventChannel,
  tenantEventHub,
  TenantEventsUnavailableError,
  useEventSubscriberForTests,
  type TenantEvent,
} from "../src/libs/events";
import { useRedisClientForTests } from "../src/libs/redis";
import { createFakePubSub, until, type FakePubSub } from "./support/fake-pubsub";

const TENANT = "11111111-1111-4111-8111-111111111111";
let pubsub: FakePubSub;

beforeEach(() => {
  pubsub = createFakePubSub();
  useRedisClientForTests(pubsub.client);
  useEventSubscriberForTests(pubsub.subscriber);
  resetTenantEventsForTests({ usageThrottleMs: 60 });
});

afterEach(() => {
  resetTenantEventsForTests();
});

afterAll(() => {
  useRedisClientForTests(undefined);
  useEventSubscriberForTests(undefined);
});

function payloads(): TenantEvent[] {
  return pubsub.published.map((entry) => JSON.parse(entry.message) as TenantEvent);
}

describe("publishTenantEvent", () => {
  it("publishes a signal-only payload on the tenant's channel", async () => {
    publishTenantEvent({ type: "email", tenantId: TENANT, userId: "user-1", id: "job-1", status: "sent" });
    await until(() => pubsub.published.length === 1);
    expect(pubsub.published[0]!.channel).toBe(`hub:events:${TENANT}`);
    const event = payloads()[0]!;
    expect(Object.keys(event).sort()).toEqual(["at", "id", "status", "tenantId", "type", "userId", "v"]);
    expect(event).toMatchObject({ v: 1, type: "email", tenantId: TENANT, userId: "user-1", id: "job-1", status: "sent" });
    expect(Number.isNaN(Date.parse(event.at))).toBe(false);
  });

  it("leaves out empty optional fields and skips events without a tenant", async () => {
    publishTenantEvent({ type: "log", tenantId: null, userId: "user-1" });
    publishTenantEvent({ type: "log", tenantId: TENANT, userId: null, id: null, status: null });
    await until(() => pubsub.published.length === 1);
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(1);
    expect(Object.keys(payloads()[0]!).sort()).toEqual(["at", "tenantId", "type", "v"]);
  });

  it("never throws or rejects when publishing fails", async () => {
    pubsub.failPublish(true);
    expect(() => publishTenantEvent({ type: "email", tenantId: TENANT })).not.toThrow();
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(0);
  });

  it("never throws when the Redis client itself fails", async () => {
    useRedisClientForTests({
      ...pubsub.client,
      publish: () => {
        throw new Error("sync failure");
      },
    });
    expect(() => publishTenantEvent({ type: "workflow", tenantId: TENANT })).not.toThrow();
    await Bun.sleep(10);
  });

  it("does nothing when Redis is not configured", async () => {
    useRedisClientForTests(null);
    expect(() => publishTenantEvent({ type: "email", tenantId: TENANT })).not.toThrow();
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(0);
  });

  it("does nothing when the client cannot publish", async () => {
    const { publish: _publish, ...withoutPublish } = pubsub.client;
    useRedisClientForTests(withoutPublish);
    publishTenantEvent({ type: "email", tenantId: TENANT });
    await Bun.sleep(10);
    expect(pubsub.published).toHaveLength(0);
  });

  it("coalesces usage signals per tenant and user to one per window, plus one trailing", async () => {
    for (let i = 0; i < 20; i++) publishTenantEvent({ type: "usage", tenantId: TENANT, userId: "user-1" });
    await until(() => pubsub.published.length === 1);
    expect(pubsub.published).toHaveLength(1);
    // The trailing signal arrives at the end of the window.
    await until(() => pubsub.published.length === 2, 500);
    await Bun.sleep(100);
    expect(pubsub.published).toHaveLength(2);
    expect(payloads().every((event) => event.type === "usage" && event.userId === "user-1")).toBe(true);
  });

  it("throttles users and tenants separately and never throttles other types", async () => {
    publishTenantEvent({ type: "usage", tenantId: TENANT, userId: "user-1" });
    publishTenantEvent({ type: "usage", tenantId: TENANT, userId: "user-2" });
    publishTenantEvent({ type: "usage", tenantId: "other-tenant", userId: "user-1" });
    for (let i = 0; i < 3; i++) publishTenantEvent({ type: "email", tenantId: TENANT, userId: "user-1" });
    await until(() => pubsub.published.length === 6);
  });

  it("sends a usage signal right away again once the window has passed", async () => {
    publishTenantEvent({ type: "usage", tenantId: TENANT });
    await until(() => pubsub.published.length === 1);
    await Bun.sleep(80);
    publishTenantEvent({ type: "usage", tenantId: TENANT });
    await until(() => pubsub.published.length === 2, 30);
  });
});

describe("parseTenantEvent", () => {
  it("accepts a valid signal and rejects anything else", () => {
    const event = buildTenantEvent({ type: "email", tenantId: TENANT, status: "sent" })!;
    expect(parseTenantEvent(JSON.stringify(event), TENANT)).toEqual(event);
    expect(parseTenantEvent(JSON.stringify(event), "other")).toBeNull();
    expect(parseTenantEvent("not json")).toBeNull();
    expect(parseTenantEvent(JSON.stringify({ ...event, v: 2 }))).toBeNull();
    expect(parseTenantEvent(JSON.stringify({ ...event, type: "secret" }))).toBeNull();
    expect(parseTenantEvent(JSON.stringify({ ...event, tenantId: 5 }))).toBeNull();
  });

  it("drops unknown fields", () => {
    const raw = JSON.stringify({ v: 1, type: "log", tenantId: TENANT, at: "2026-01-01T00:00:00.000Z", body: "x" });
    expect(parseTenantEvent(raw)).toEqual({ v: 1, type: "log", tenantId: TENANT, at: "2026-01-01T00:00:00.000Z" });
  });
});

describe("tenantEventHub", () => {
  it("shares one subscriber connection and fans out per tenant", async () => {
    const a: TenantEvent[] = [];
    const b: TenantEvent[] = [];
    const other: TenantEvent[] = [];
    const offA = await tenantEventHub.subscribe(TENANT, (event) => a.push(event));
    const offB = await tenantEventHub.subscribe(TENANT, (event) => b.push(event));
    const offOther = await tenantEventHub.subscribe("other-tenant", (event) => other.push(event));
    expect(pubsub.subscribers).toHaveLength(1);
    expect(pubsub.subscribers[0]!.calls.filter((call) => call.startsWith("subscribe"))).toEqual([
      `subscribe ${tenantEventChannel(TENANT)}`,
      `subscribe ${tenantEventChannel("other-tenant")}`,
    ]);

    publishTenantEvent({ type: "email", tenantId: TENANT });
    await until(() => a.length === 1 && b.length === 1);
    expect(other).toHaveLength(0);

    offA();
    offA();
    expect(pubsub.subscribers[0]!.channels.has(tenantEventChannel(TENANT))).toBe(true);
    offB();
    expect(pubsub.subscribers[0]!.channels.has(tenantEventChannel(TENANT))).toBe(false);
    expect(tenantEventHub.listenerCount(TENANT)).toBe(0);
    offOther();
    expect(tenantEventHub.listenerCount()).toBe(0);
  });

  it("ignores malformed messages and messages for another tenant on a channel", async () => {
    const seen: TenantEvent[] = [];
    const off = await tenantEventHub.subscribe(TENANT, (event) => seen.push(event));
    await pubsub.emit(tenantEventChannel(TENANT), "garbage");
    await pubsub.emit(tenantEventChannel(TENANT), { v: 1, type: "email", tenantId: "other", at: "x" });
    await pubsub.emit(tenantEventChannel(TENANT), { v: 1, type: "email", tenantId: TENANT, at: "x" });
    expect(seen).toHaveLength(1);
    off();
  });

  it("keeps delivering when one listener throws", async () => {
    const seen: TenantEvent[] = [];
    const offBad = await tenantEventHub.subscribe(TENANT, () => {
      throw new Error("listener bug");
    });
    const offGood = await tenantEventHub.subscribe(TENANT, (event) => seen.push(event));
    await pubsub.emit(tenantEventChannel(TENANT), buildTenantEvent({ type: "log", tenantId: TENANT }));
    expect(seen).toHaveLength(1);
    offBad();
    offGood();
  });

  it("is unavailable without Redis and retries the connection later", async () => {
    useRedisClientForTests(null);
    useEventSubscriberForTests(async () => null);
    expect(await tenantEventHub.available()).toBe(false);
    await expect(tenantEventHub.subscribe(TENANT, () => {})).rejects.toBeInstanceOf(TenantEventsUnavailableError);
    useEventSubscriberForTests(pubsub.subscriber);
    expect(await tenantEventHub.available()).toBe(true);
  });

  it("rejects and cleans up when SUBSCRIBE fails", async () => {
    pubsub.failSubscribe(true);
    await expect(tenantEventHub.subscribe(TENANT, () => {})).rejects.toBeInstanceOf(TenantEventsUnavailableError);
    expect(tenantEventHub.listenerCount(TENANT)).toBe(0);
    pubsub.failSubscribe(false);
    const off = await tenantEventHub.subscribe(TENANT, () => {});
    expect(tenantEventHub.listenerCount(TENANT)).toBe(1);
    off();
  });
});
