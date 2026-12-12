import type { QueryKey } from "@tanstack/react-query";

/**
 * Realtime updates for the dashboard: a server-sent event stream from
 * `GET /api/dashboard/stream` carries change signals (never data); on a
 * signal the dashboard invalidates the matching TanStack Query keys and the
 * pages refetch from the usual endpoints.
 *
 * The stream is read with `fetch` rather than `EventSource` so bearer-token
 * sign-ins work (EventSource cannot send an Authorization header).
 */

export const realtimeEventTypes = ["email", "log", "usage", "workflow"] as const;
export type RealtimeEventType = (typeof realtimeEventTypes)[number];

export type RealtimeSignal = {
  v: 1;
  type: RealtimeEventType;
  tenantId: string;
  userId?: string;
  id?: string;
  status?: string;
  at: string;
};

/**
 * - connecting: opening or reopening the stream.
 * - live: the stream is open; no polling needed.
 * - fallback: the server has no stream (204, 404, 503) or it keeps failing.
 * - off: not connected on purpose (tab hidden, signed out, not allowed).
 */
export type RealtimeStatus = "connecting" | "live" | "fallback" | "off";

// ------------------------------------------------------------------ parser

export type SseMessage = { event: string; data: string; id?: string };

/** Incremental parser for the `text/event-stream` format. */
export class SseParser {
  private buffer = "";
  private eventName = "";
  private dataLines: string[] = [];
  private lastId: string | undefined;
  /** Reconnection time from the last `retry:` field, if any. */
  retry: number | null = null;

  push(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const messages: SseMessage[] = [];
    // A trailing "\r" may be the first half of "\r\n": wait for the next chunk.
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) break;
      if (match[0] === "\r" && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const message = this.line(line);
      if (message) messages.push(message);
    }
    return messages;
  }

  private line(line: string): SseMessage | null {
    if (line === "") {
      const message =
        this.dataLines.length > 0
          ? { event: this.eventName || "message", data: this.dataLines.join("\n"), id: this.lastId }
          : null;
      this.eventName = "";
      this.dataLines = [];
      return message;
    }
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.eventName = value;
    else if (field === "data") this.dataLines.push(value);
    else if (field === "id" && !value.includes("\0")) this.lastId = value;
    else if (field === "retry" && /^\d+$/.test(value)) this.retry = Number(value);
    return null;
  }
}

/** A change signal from an SSE message, or null for other events and bad data. */
export function toSignal(message: SseMessage): RealtimeSignal | null {
  if (!realtimeEventTypes.includes(message.event as RealtimeEventType)) return null;
  try {
    const value = JSON.parse(message.data) as Partial<RealtimeSignal> | null;
    if (!value || value.v !== 1 || value.type !== message.event || typeof value.tenantId !== "string") return null;
    return value as RealtimeSignal;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ invalidation

/**
 * Query keys to refetch for a signal. Keys are prefixes: every scope and
 * page size of a list matches.
 */
export function invalidationKeys(type: RealtimeEventType, cacheKey: string): QueryKey[] {
  switch (type) {
    case "email":
      // Email events (Emails page and the Email page's recent list) and the
      // email totals of the overview and analytics.
      return [
        ["dashboard", cacheKey, "email-events"],
        ["dashboard", cacheKey, "summary"],
        ["dashboard", cacheKey, "analytics"],
      ];
    case "log":
      return [["dashboard", cacheKey, "logs"]];
    case "usage":
      return [
        ["dashboard", cacheKey, "usage"],
        ["dashboard", cacheKey, "analytics"],
        ["dashboard", cacheKey, "summary"],
        ["usage", cacheKey],
      ];
    case "workflow":
      return [["workflows", cacheKey, "runs"]];
  }
}

/** Every key a signal can touch: refetched after missed signals (tab hidden, reconnect). */
export function resyncKeys(cacheKey: string): QueryKey[] {
  const seen = new Set<string>();
  const keys: QueryKey[] = [];
  for (const type of realtimeEventTypes) {
    for (const key of invalidationKeys(type, cacheKey)) {
      const id = JSON.stringify(key);
      if (seen.has(id)) continue;
      seen.add(id);
      keys.push(key);
    }
  }
  return keys;
}

type Timers = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const defaultTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Collects signals and invalidates once per batch: the first signal starts
 * a `delayMs` window, later ones join it, and each key is invalidated once.
 */
export function createInvalidationBatcher(
  invalidate: (key: QueryKey) => void,
  cacheKey: string,
  delayMs = 300,
  timers: Timers = defaultTimers,
) {
  const pending = new Set<RealtimeEventType>();
  let timer: unknown = null;

  const run = (keys: QueryKey[]) => {
    const seen = new Set<string>();
    for (const key of keys) {
      const id = JSON.stringify(key);
      if (seen.has(id)) continue;
      seen.add(id);
      invalidate(key);
    }
  };

  const flush = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    const types = [...pending];
    pending.clear();
    run(types.flatMap((type) => invalidationKeys(type, cacheKey)));
  };

  return {
    add(type: RealtimeEventType) {
      pending.add(type);
      if (timer === null) timer = timers.setTimeout(flush, delayMs);
    },
    flush,
    /** Invalidate everything a signal could have changed, now. */
    resync() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      pending.clear();
      run(resyncKeys(cacheKey));
    },
    cancel() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}

// ---------------------------------------------------------------- polling

/** Poll interval for email events when the stream is not live. */
export const fallbackEmailPollMs = 5_000;

/**
 * refetchInterval for email event lists: without a live stream, poll while
 * any loaded email is still queued or processing; otherwise do not poll.
 */
export function emailPollInterval(
  status: RealtimeStatus,
  events: ReadonlyArray<{ status: string }> | undefined,
): number | false {
  if (status === "live") return false;
  return events?.some((event) => event.status === "queued" || event.status === "processing")
    ? fallbackEmailPollMs
    : false;
}

// ------------------------------------------------------------- connection

export const defaultRetryMs = 3_000;
export const maxBackoffMs = 30_000;
/** Wait before asking again a server that has no stream. */
export const unavailableRetryMs = 60_000;
/** Consecutive failures before falling back to polling. */
export const failuresBeforeFallback = 3;

/** Exponential backoff from the server's `retry` hint, capped, with jitter (50 to 100 %). */
export function backoffDelay(
  attempt: number,
  baseMs = defaultRetryMs,
  random: () => number = Math.random,
  maxMs = maxBackoffMs,
): number {
  const full = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(full * (0.5 + random() * 0.5));
}

export type RealtimeOptions = {
  /** Full stream URL, e.g. `https://hub.example.com/api/dashboard/stream`. */
  url: string;
  /** Bearer token; empty or null means the session cookie. */
  token?: string | null;
  /** Tenant id or slug for `x-tenant-id`. */
  tenant?: string | null;
  onSignal: (signal: RealtimeSignal) => void;
  onStatus: (status: RealtimeStatus) => void;
  /** Called when the stream is open again after a drop (signals may have been missed). */
  onReconnect?: () => void;
  fetch?: typeof fetch;
  timers?: Timers;
  random?: () => number;
};

/** Open the stream and keep it open until `stop()`. */
export function startRealtime(options: RealtimeOptions): { stop: () => void } {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timers = options.timers ?? defaultTimers;
  const random = options.random ?? Math.random;
  let stopped = false;
  let abort: AbortController | null = null;
  let timer: unknown = null;
  let attempt = 0;
  let failures = 0;
  let retryMs = defaultRetryMs;
  let connectedBefore = false;
  let status: RealtimeStatus | null = null;

  const setStatus = (next: RealtimeStatus) => {
    if (stopped || next === status) return;
    status = next;
    options.onStatus(next);
  };

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      void connect();
    }, delayMs);
  };

  const failed = () => {
    failures += 1;
    setStatus(failures >= failuresBeforeFallback ? "fallback" : "connecting");
    schedule(backoffDelay(attempt, retryMs, random));
    attempt += 1;
  };

  async function connect(): Promise<void> {
    if (stopped) return;
    if (status !== "fallback") setStatus("connecting");
    const controller = new AbortController();
    abort = controller;
    const headers: Record<string, string> = { accept: "text/event-stream" };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.tenant) headers["x-tenant-id"] = options.tenant;

    let response: Response;
    try {
      response = await fetchImpl(options.url, {
        headers,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      if (stopped || controller.signal.aborted) return;
      failed();
      return;
    }
    if (stopped) return;

    if (response.status === 401 || response.status === 403) {
      // Not signed in (any more) or not allowed: stop asking.
      setStatus("off");
      return;
    }
    if ([204, 404, 501, 503].includes(response.status)) {
      // The server has no stream (Redis not configured, older API): poll instead.
      failures = Math.max(failures, failuresBeforeFallback);
      setStatus("fallback");
      schedule(unavailableRetryMs);
      return;
    }
    if (response.status === 429) {
      failures += 1;
      setStatus("fallback");
      schedule(maxBackoffMs);
      return;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !contentType.includes("text/event-stream")) {
      failed();
      return;
    }

    const parser = new SseParser();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        for (const message of parser.push(decoder.decode(value, { stream: true }))) {
          if (parser.retry !== null) retryMs = parser.retry;
          if (message.event === "ready") {
            attempt = 0;
            failures = 0;
            setStatus("live");
            if (connectedBefore) options.onReconnect?.();
            connectedBefore = true;
            continue;
          }
          const signal = toSignal(message);
          if (signal) options.onSignal(signal);
        }
        if (parser.retry !== null) retryMs = parser.retry;
      }
    } catch {
      // Network drop or abort; handled below.
    }
    if (stopped || controller.signal.aborted) return;
    // The stream ended: open it again.
    failed();
  }

  void connect();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      abort?.abort();
    },
  };
}
