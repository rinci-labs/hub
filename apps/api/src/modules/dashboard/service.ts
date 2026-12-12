import { ErrorResponses } from "../../libs/errors";
import { tenantEventHub, TenantEventsUnavailableError, type TenantEvent } from "../../libs/events";
import { logger } from "../../libs/logger";
import { AuthManager } from "../auth/service";
import type { AuthContext } from "../auth/types";

export const STREAM_RETRY_MS = 3_000;
export const STREAM_HEARTBEAT_MS = 25_000;
export const MAX_STREAMS_PER_USER = 5;

let heartbeatMs = STREAM_HEARTBEAT_MS;

/** Open streams per user in this process. */
const openStreams = new Map<string, number>();

function canManage(auth: AuthContext): boolean {
  try {
    AuthManager.requireManager(auth);
    return true;
  } catch {
    return false;
  }
}

function reserveSlot(userId: string): boolean {
  const current = openStreams.get(userId) ?? 0;
  if (current >= MAX_STREAMS_PER_USER) return false;
  openStreams.set(userId, current + 1);
  return true;
}

function releaseSlot(userId: string): void {
  const current = openStreams.get(userId) ?? 0;
  if (current <= 1) openStreams.delete(userId);
  else openStreams.set(userId, current - 1);
}

/** Who may see an event: managers see the whole tenant, members only their own activity. */
export function streamEventVisible(event: TenantEvent, viewer: { userId: string; seeAll: boolean }): boolean {
  return viewer.seeAll || event.userId === viewer.userId;
}

export const DashboardStreamService = {
  /**
   * Server-sent events with change signals for the caller's current tenant.
   * Members get signals for their own activity; tenant admins, owners and
   * platform admins get every signal of the tenant. Throws 429 past
   * MAX_STREAMS_PER_USER open streams and 503 when Redis is not available.
   */
  async open(auth: AuthContext, request: Request): Promise<Response> {
    AuthManager.requireScope(auth, "user");
    const tenant = AuthManager.requireTenant(auth);
    const viewer = { userId: auth.user.id, seeAll: canManage(auth) };

    if (!reserveSlot(auth.user.id)) {
      throw ErrorResponses.tooManyRequests(
        `At most ${MAX_STREAMS_PER_USER} realtime streams per user are allowed`,
      );
    }

    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let unsubscribe: (() => void) | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      unsubscribe?.();
      unsubscribe = null;
      releaseSlot(auth.user.id);
      request.signal.removeEventListener("abort", cleanup);
      try {
        controller?.close();
      } catch {
        // Already closed or errored by the runtime.
      }
    };

    const write = (text: string) => {
      if (closed || !controller) return;
      try {
        controller.enqueue(encoder.encode(text));
      } catch (error) {
        logger.debug({ err: error }, "Realtime stream write failed");
        cleanup();
      }
    };

    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
      },
      cancel() {
        cleanup();
      },
    });

    try {
      unsubscribe = await tenantEventHub.subscribe(tenant.id, (event) => {
        if (!streamEventVisible(event, viewer)) return;
        write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      });
    } catch (error) {
      cleanup();
      if (error instanceof TenantEventsUnavailableError) {
        throw ErrorResponses.serviceUnavailable("Realtime events");
      }
      throw error;
    }

    if (request.signal.aborted) {
      cleanup();
    } else {
      request.signal.addEventListener("abort", cleanup, { once: true });
      write(`retry: ${STREAM_RETRY_MS}\n\n`);
      write(`event: ready\ndata: ${JSON.stringify({ v: 1, tenantId: tenant.id, scope: viewer.seeAll ? "all" : "mine" })}\n\n`);
      heartbeat = setInterval(() => write(": ping\n\n"), heartbeatMs);
    }

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        connection: "keep-alive",
      },
    });
  },

  /** Open streams for `userId` in this process. */
  openStreams(userId: string): number {
    return openStreams.get(userId) ?? 0;
  },
};

/** Clear per-user counts and change the heartbeat interval (default 25 s). */
export function resetDashboardStreamsForTests(options: { heartbeatMs?: number } = {}): void {
  openStreams.clear();
  heartbeatMs = options.heartbeatMs ?? STREAM_HEARTBEAT_MS;
}
