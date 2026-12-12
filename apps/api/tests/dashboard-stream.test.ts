import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import {
  buildTenantEvent,
  resetTenantEventsForTests,
  tenantEventChannel,
  tenantEventHub,
  useEventSubscriberForTests,
} from "../src/libs/events";
import { useRedisClientForTests } from "../src/libs/redis";
import { AuthRepository } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole, UserRole } from "../src/modules/auth/types";
import {
  DashboardStreamService,
  MAX_STREAMS_PER_USER,
  resetDashboardStreamsForTests,
} from "../src/modules/dashboard/service";
import { createFakePubSub, until, type FakePubSub } from "./support/fake-pubsub";

const ACME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const originals = {
  authenticate: AuthManager.authenticate,
  recordUsage: AuthRepository.recordUsage,
};
let caller: AuthContext | null;
let pubsub: FakePubSub;
const open: Array<{ controller: AbortController; reader?: ReadableStreamDefaultReader<Uint8Array> }> = [];

function as(
  role: TenantRole,
  options: { userId?: string; tenantId?: string; userRole?: UserRole; scopes?: AuthScope[]; method?: AuthContext["method"] } = {},
): AuthContext {
  return {
    user: { id: options.userId ?? `user-${role}`, email: `${role}@acme.test`, role: options.userRole ?? "user" },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant: { id: options.tenantId ?? ACME, slug: "acme", name: "Acme", role, settings: {} },
  };
}

beforeAll(() => {
  AuthManager.authenticate = (async () => caller) as typeof AuthManager.authenticate;
  AuthRepository.recordUsage = (async () => undefined) as typeof AuthRepository.recordUsage;
});

beforeEach(() => {
  pubsub = createFakePubSub();
  useRedisClientForTests(pubsub.client);
  useEventSubscriberForTests(pubsub.subscriber);
  resetTenantEventsForTests();
  resetDashboardStreamsForTests();
  caller = as("member", { userId: "user-1" });
});

afterEach(async () => {
  for (const entry of open.splice(0)) {
    entry.controller.abort();
    await entry.reader?.cancel().catch(() => undefined);
  }
  resetDashboardStreamsForTests();
});

afterAll(() => {
  AuthManager.authenticate = originals.authenticate;
  AuthRepository.recordUsage = originals.recordUsage;
  useRedisClientForTests(undefined);
  useEventSubscriberForTests(undefined);
});

async function connect(headers: Record<string, string> = { authorization: "Bearer test" }) {
  const controller = new AbortController();
  const response = await app.handle(
    new Request("http://localhost/api/dashboard/stream", { headers, signal: controller.signal }),
  );
  const entry: (typeof open)[number] = { controller };
  open.push(entry);
  if (response.status !== 200 || !response.body) return { response, controller, read: async () => "" };
  const reader = response.body.getReader();
  entry.reader = reader;
  const decoder = new TextDecoder();
  let buffer = "";
  /** Read until the buffer contains `marker`; returns everything read so far. */
  const read = async (marker: string, timeoutMs = 1_000): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    while (!buffer.includes(marker)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timed out waiting for ${JSON.stringify(marker)} in ${JSON.stringify(buffer)}`);
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(remaining).then(() => ({ done: false, value: undefined, timeout: true as const })),
      ]);
      if ("timeout" in chunk) continue;
      if (chunk.done) throw new Error(`stream ended before ${JSON.stringify(marker)}: ${JSON.stringify(buffer)}`);
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    return buffer;
  };
  return { response, controller, read, text: () => buffer };
}

function emit(tenantId: string, input: { type: "email" | "log" | "usage" | "workflow"; userId?: string; id?: string }) {
  return pubsub.emit(tenantEventChannel(tenantId), buildTenantEvent({ ...input, tenantId }));
}

describe("GET /api/dashboard/stream", () => {
  it("requires authentication", async () => {
    caller = null;
    const { response } = await connect({});
    expect(response.status).toBe(401);
    expect(tenantEventHub.listenerCount()).toBe(0);
  });

  it("requires the user scope (API keys without it are refused)", async () => {
    caller = as("owner", { method: "api_key", scopes: ["emails:send"] });
    expect((await connect()).response.status).toBe(403);
  });

  it("answers with SSE headers, a retry hint and a ready event", async () => {
    const stream = await connect();
    expect(stream.response.status).toBe(200);
    const headers = stream.response.headers;
    expect(headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(headers.get("x-accel-buffering")).toBe("no");
    expect(headers.get("connection")).toBe("keep-alive");
    const text = await stream.read("event: ready");
    expect(text.startsWith("retry: 3000\n\n")).toBe(true);
    await stream.read("\n\n", 100);
    expect(text).toContain(`"tenantId":"${ACME}"`);
    expect(text).toContain(`"scope":"mine"`);
  });

  it("is scoped to the caller's tenant", async () => {
    const stream = await connect();
    await stream.read("event: ready");
    expect(pubsub.subscribers[0]!.channels).toEqual(new Set([tenantEventChannel(ACME)]));
    await emit(OTHER, { type: "email", userId: "user-1", id: "other-tenant" });
    await emit(ACME, { type: "email", userId: "user-1", id: "mine" });
    const text = await stream.read('"id":"mine"');
    expect(text).not.toContain("other-tenant");
    expect(text).toContain("event: email\ndata: {");
  });

  it("sends members only their own events", async () => {
    const stream = await connect();
    await stream.read("event: ready");
    await emit(ACME, { type: "email", userId: "user-2", id: "someone-else" });
    await emit(ACME, { type: "log", id: "no-user" });
    await emit(ACME, { type: "workflow", userId: "user-1", id: "own-run" });
    const text = await stream.read('"id":"own-run"');
    expect(text).not.toContain("someone-else");
    expect(text).not.toContain("no-user");
  });

  it("sends tenant admins every event of the tenant", async () => {
    caller = as("admin", { userId: "admin-1" });
    const stream = await connect();
    expect(await stream.read("event: ready")).toContain(`"scope":"all"`);
    await emit(ACME, { type: "email", userId: "user-2", id: "a" });
    await emit(ACME, { type: "log", id: "b" });
    await emit(ACME, { type: "usage", userId: "admin-1", id: "c" });
    const text = await stream.read('"id":"c"');
    expect(text).toContain('"id":"a"');
    expect(text).toContain('"id":"b"');
  });

  it("sends platform admins every event of the tenant they act on", async () => {
    caller = as("member", { userId: "platform-1", userRole: "admin" });
    const stream = await connect();
    await stream.read("event: ready");
    await emit(ACME, { type: "email", userId: "user-2", id: "x" });
    await stream.read('"id":"x"');
  });

  it("writes a heartbeat comment", async () => {
    resetDashboardStreamsForTests({ heartbeatMs: 20 });
    const stream = await connect();
    await stream.read(": ping\n\n");
  });

  it("limits open streams per user", async () => {
    for (let i = 0; i < MAX_STREAMS_PER_USER; i++) {
      expect((await connect()).response.status).toBe(200);
    }
    const refused = await connect();
    expect(refused.response.status).toBe(429);
    expect(DashboardStreamService.openStreams("user-1")).toBe(MAX_STREAMS_PER_USER);
    // Another user is not affected.
    caller = as("member", { userId: "user-2" });
    expect((await connect()).response.status).toBe(200);
  });

  it("cleans up when the client goes away", async () => {
    const first = await connect();
    const second = await connect();
    await first.read("event: ready");
    expect(tenantEventHub.listenerCount(ACME)).toBe(2);
    expect(DashboardStreamService.openStreams("user-1")).toBe(2);

    first.controller.abort();
    await until(() => tenantEventHub.listenerCount(ACME) === 1);
    expect(DashboardStreamService.openStreams("user-1")).toBe(1);
    expect(pubsub.subscribers[0]!.channels.has(tenantEventChannel(ACME))).toBe(true);

    // Cancelling the body (what the runtime does on disconnect) also cleans up.
    await open[1]!.reader!.cancel();
    await until(() => tenantEventHub.listenerCount(ACME) === 0);
    expect(DashboardStreamService.openStreams("user-1")).toBe(0);
    // The last client left: the tenant channel is unsubscribed.
    expect(pubsub.subscribers[0]!.channels.has(tenantEventChannel(ACME))).toBe(false);
    void second;
  });

  it("answers 503 when Redis is not configured, without holding a slot", async () => {
    useRedisClientForTests(null);
    useEventSubscriberForTests(async () => null);
    const { response } = await connect();
    expect(response.status).toBe(503);
    expect(DashboardStreamService.openStreams("user-1")).toBe(0);
  });

  it("answers 503 when subscribing fails", async () => {
    pubsub.failSubscribe(true);
    expect((await connect()).response.status).toBe(503);
    expect(DashboardStreamService.openStreams("user-1")).toBe(0);
    expect(tenantEventHub.listenerCount()).toBe(0);
  });
});
