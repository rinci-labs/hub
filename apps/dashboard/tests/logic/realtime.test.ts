import { describe, expect, it } from "bun:test";
import type { QueryKey } from "@tanstack/react-query";

import {
  SseParser,
  backoffDelay,
  createInvalidationBatcher,
  emailPollInterval,
  fallbackEmailPollMs,
  invalidationKeys,
  maxBackoffMs,
  resyncKeys,
  startRealtime,
  toSignal,
  unavailableRetryMs,
  type RealtimeSignal,
  type RealtimeStatus,
} from "@/realtime";

// ------------------------------------------------------------------ helpers

/** Timers that run only when the test says so. */
function manualTimers() {
  let next = 1;
  const pending = new Map<number, { callback: () => void; ms: number }>();
  return {
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { callback, ms });
        return id;
      },
      clearTimeout: (handle: unknown) => {
        pending.delete(handle as number);
      },
    },
    pending,
    delays: () => [...pending.values()].map((entry) => entry.ms),
    runAll() {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, entry] of entries) entry.callback();
    },
  };
}

/** A streaming SSE response the test writes to. */
function sseResponse(init: { status?: number; contentType?: string } = {}) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(body, {
      status: init.status ?? 200,
      headers: { "content-type": init.contentType ?? "text/event-stream; charset=utf-8" },
    }),
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

const signal = (type: RealtimeSignal["type"], extra: Partial<RealtimeSignal> = {}): string =>
  `event: ${type}\ndata: ${JSON.stringify({ v: 1, type, tenantId: "t-1", at: "2026-01-01T00:00:00Z", ...extra })}\n\n`;

async function settle(times = 5) {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

// ------------------------------------------------------------------ parser

describe("SseParser", () => {
  it("parses events, multi-line data, ids, retry and ignores comments", () => {
    const parser = new SseParser();
    const messages = parser.push(
      "retry: 3000\n\n: ping\n\nevent: email\ndata: {\"a\":1}\n\nid: 7\ndata: one\ndata: two\n\n",
    );
    expect(parser.retry).toBe(3000);
    expect(messages).toEqual([
      { event: "email", data: '{"a":1}', id: undefined },
      { event: "message", data: "one\ntwo", id: "7" },
    ]);
  });

  it("handles chunks split anywhere, including inside CRLF", () => {
    const parser = new SseParser();
    const text = "event: log\r\ndata: {\"x\":true}\r\n\r\n";
    const messages = [];
    for (const char of text) messages.push(...parser.push(char));
    expect(messages).toEqual([{ event: "log", data: '{"x":true}', id: undefined }]);
  });

  it("drops events without data and ignores a bad retry value", () => {
    const parser = new SseParser();
    expect(parser.push("event: ready\n\nretry: soon\n\n")).toEqual([]);
    expect(parser.retry).toBeNull();
  });

  it("strips only one leading space and accepts fields without a value", () => {
    const parser = new SseParser();
    expect(parser.push("data:  spaced\ndata\n\n")).toEqual([{ event: "message", data: " spaced\n", id: undefined }]);
  });
});

describe("toSignal", () => {
  it("accepts known signal types and rejects the rest", () => {
    const good = { event: "email", data: JSON.stringify({ v: 1, type: "email", tenantId: "t", at: "x" }) };
    expect(toSignal(good)?.type).toBe("email");
    expect(toSignal({ event: "ready", data: "{}" })).toBeNull();
    expect(toSignal({ event: "email", data: "not json" })).toBeNull();
    expect(toSignal({ event: "email", data: JSON.stringify({ v: 2, type: "email", tenantId: "t" }) })).toBeNull();
    expect(toSignal({ event: "email", data: JSON.stringify({ v: 1, type: "log", tenantId: "t" }) })).toBeNull();
  });
});

// ------------------------------------------------------------ invalidation

describe("invalidation mapping", () => {
  it("maps each signal type to the dashboard's query keys for the session", () => {
    expect(invalidationKeys("email", "ck")).toEqual([
      ["dashboard", "ck", "email-events"],
      ["dashboard", "ck", "summary"],
      ["dashboard", "ck", "analytics"],
    ]);
    expect(invalidationKeys("log", "ck")).toEqual([["dashboard", "ck", "logs"]]);
    expect(invalidationKeys("usage", "ck")).toEqual([
      ["dashboard", "ck", "usage"],
      ["dashboard", "ck", "analytics"],
      ["dashboard", "ck", "summary"],
      ["usage", "ck"],
    ]);
    expect(invalidationKeys("workflow", "ck")).toEqual([["workflows", "ck", "runs"]]);
  });

  it("resyncs every key once", () => {
    const keys = resyncKeys("ck").map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(7);
  });
});

describe("createInvalidationBatcher", () => {
  it("batches signals inside the window and invalidates each key once", () => {
    const clock = manualTimers();
    const invalidated: QueryKey[] = [];
    const batcher = createInvalidationBatcher((key) => invalidated.push(key), "ck", 300, clock.timers);
    batcher.add("email");
    batcher.add("email");
    batcher.add("usage");
    expect(invalidated).toEqual([]);
    expect(clock.delays()).toEqual([300]);
    clock.runAll();
    const ids = invalidated.map((key) => JSON.stringify(key));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(JSON.stringify(["dashboard", "ck", "email-events"]));
    expect(ids).toContain(JSON.stringify(["usage", "ck"]));
    expect(ids).not.toContain(JSON.stringify(["dashboard", "ck", "logs"]));
  });

  it("starts a new window after a flush and can be cancelled", () => {
    const clock = manualTimers();
    const invalidated: QueryKey[] = [];
    const batcher = createInvalidationBatcher((key) => invalidated.push(key), "ck", 300, clock.timers);
    batcher.add("log");
    clock.runAll();
    expect(invalidated).toEqual([["dashboard", "ck", "logs"]]);
    batcher.add("workflow");
    batcher.cancel();
    expect(clock.pending.size).toBe(0);
    clock.runAll();
    expect(invalidated).toHaveLength(1);
  });

  it("resync invalidates everything right away", () => {
    const clock = manualTimers();
    const invalidated: QueryKey[] = [];
    const batcher = createInvalidationBatcher((key) => invalidated.push(key), "ck", 300, clock.timers);
    batcher.add("log");
    batcher.resync();
    expect(invalidated).toHaveLength(resyncKeys("ck").length);
    expect(clock.pending.size).toBe(0);
  });
});

// ---------------------------------------------------------------- polling

describe("emailPollInterval", () => {
  const queued = [{ status: "sent" }, { status: "queued" }];
  const processing = [{ status: "processing" }];
  const done = [{ status: "sent" }, { status: "failed" }];

  it("never polls while the stream is live", () => {
    expect(emailPollInterval("live", queued)).toBe(false);
  });

  it("polls without a live stream only while an email is in flight", () => {
    for (const status of ["fallback", "connecting", "off"] as RealtimeStatus[]) {
      expect(emailPollInterval(status, queued)).toBe(fallbackEmailPollMs);
      expect(emailPollInterval(status, processing)).toBe(fallbackEmailPollMs);
      expect(emailPollInterval(status, done)).toBe(false);
      expect(emailPollInterval(status, undefined)).toBe(false);
    }
    expect(fallbackEmailPollMs).toBe(5000);
  });
});

// ------------------------------------------------------------- connection

describe("backoffDelay", () => {
  it("doubles from the retry hint, caps and applies jitter", () => {
    expect(backoffDelay(0, 3000, () => 1)).toBe(3000);
    expect(backoffDelay(1, 3000, () => 1)).toBe(6000);
    expect(backoffDelay(2, 3000, () => 0)).toBe(6000);
    expect(backoffDelay(10, 3000, () => 1)).toBe(maxBackoffMs);
  });
});

describe("startRealtime", () => {
  function setup(responses: Array<() => Response | Promise<Response>>) {
    const clock = manualTimers();
    const statuses: RealtimeStatus[] = [];
    const signals: RealtimeSignal[] = [];
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    let reconnects = 0;
    let index = 0;
    const connection = startRealtime({
      url: "https://hub.test/api/dashboard/stream",
      token: "hub_key",
      tenant: "acme",
      onSignal: (value) => signals.push(value),
      onStatus: (value) => statuses.push(value),
      onReconnect: () => {
        reconnects += 1;
      },
      fetch: (async (url: string, init?: RequestInit) => {
        requests.push({ url, init });
        const next = responses[Math.min(index, responses.length - 1)]!;
        index += 1;
        return next();
      }) as typeof fetch,
      timers: clock.timers,
      random: () => 1,
    });
    return { clock, statuses, signals, requests, connection, reconnects: () => reconnects };
  }

  it("sends the bearer token, tenant and cookies, goes live and forwards signals", async () => {
    const stream = sseResponse();
    const t = setup([() => stream.response]);
    stream.write("retry: 3000\n\n");
    stream.write(`event: ready\ndata: {"v":1}\n\n`);
    stream.write(signal("email", { id: "job-1", status: "sent" }));
    stream.write(": ping\n\n");
    stream.write(signal("workflow"));
    await settle();
    const headers = new Headers(t.requests[0]!.init?.headers);
    expect(t.requests[0]!.url).toBe("https://hub.test/api/dashboard/stream");
    expect(headers.get("authorization")).toBe("Bearer hub_key");
    expect(headers.get("x-tenant-id")).toBe("acme");
    expect(t.requests[0]!.init?.credentials).toBe("include");
    expect(t.statuses).toEqual(["connecting", "live"]);
    expect(t.signals.map((value) => value.type)).toEqual(["email", "workflow"]);
    expect(t.signals[0]).toMatchObject({ id: "job-1", status: "sent" });
    t.connection.stop();
    expect(t.requests[0]!.init?.signal?.aborted).toBe(true);
  });

  it("reconnects with backoff after the stream ends, using the server's retry, and resyncs", async () => {
    const first = sseResponse();
    const second = sseResponse();
    const t = setup([() => first.response, () => second.response]);
    first.write("retry: 1000\n\nevent: ready\ndata: {}\n\n");
    await settle();
    first.end();
    await settle();
    expect(t.statuses).toEqual(["connecting", "live", "connecting"]);
    expect(t.clock.delays()).toEqual([1000]);
    t.clock.runAll();
    second.write("event: ready\ndata: {}\n\n");
    await settle();
    expect(t.requests).toHaveLength(2);
    expect(t.statuses.at(-1)).toBe("live");
    expect(t.reconnects()).toBe(1);
    t.connection.stop();
  });

  it("backs off exponentially on network errors and falls back to polling after repeated failures", async () => {
    const t = setup([
      () => {
        throw new TypeError("network down");
      },
    ]);
    await settle();
    expect(t.clock.delays()).toEqual([3000]);
    t.clock.runAll();
    await settle();
    expect(t.clock.delays()).toEqual([6000]);
    expect(t.statuses.at(-1)).toBe("connecting");
    t.clock.runAll();
    await settle();
    expect(t.clock.delays()).toEqual([12000]);
    expect(t.statuses.at(-1)).toBe("fallback");
    t.connection.stop();
    expect(t.clock.pending.size).toBe(0);
  });

  it("falls back at once when the server has no stream (204 or 503) and asks again later", async () => {
    for (const status of [204, 503]) {
      const t = setup([() => new Response(null, { status })]);
      await settle();
      expect(t.statuses).toEqual(["connecting", "fallback"]);
      expect(t.clock.delays()).toEqual([unavailableRetryMs]);
      t.connection.stop();
    }
  });

  it("waits the longest backoff when refused with 429", async () => {
    const t = setup([() => new Response(null, { status: 429 })]);
    await settle();
    expect(t.statuses.at(-1)).toBe("fallback");
    expect(t.clock.delays()).toEqual([maxBackoffMs]);
    t.connection.stop();
  });

  it("stops for good when not signed in", async () => {
    const t = setup([() => new Response(null, { status: 401 })]);
    await settle();
    expect(t.statuses).toEqual(["connecting", "off"]);
    expect(t.clock.pending.size).toBe(0);
  });

  it("treats a non-SSE answer as a failure", async () => {
    const t = setup([() => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })]);
    await settle();
    expect(t.clock.delays()).toEqual([3000]);
    t.connection.stop();
  });

  it("sends no Authorization header for cookie sessions", async () => {
    const clock = manualTimers();
    let init: RequestInit | undefined;
    const connection = startRealtime({
      url: "https://hub.test/api/dashboard/stream",
      token: null,
      tenant: null,
      onSignal: () => {},
      onStatus: () => {},
      fetch: (async (_url: string, value?: RequestInit) => {
        init = value;
        return new Response(null, { status: 204 });
      }) as typeof fetch,
      timers: clock.timers,
    });
    await settle();
    const headers = new Headers(init?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-tenant-id")).toBe(false);
    expect(init?.credentials).toBe("include");
    connection.stop();
  });
});
