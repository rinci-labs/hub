import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request / per-job context. Everything logged while a context is active
 * is tagged with these fields automatically (see libs/logger).
 */
export interface RequestContext {
  requestId?: string;
  tenantId?: string;
  userId?: string;
  apiKeyId?: string;
  method?: string;
  path?: string;
  queue?: string;
  jobId?: string;
  runId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Accept a caller-supplied request id only if it is short and log-safe. */
export function sanitizeRequestId(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && REQUEST_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function newRequestId(): string {
  return crypto.randomUUID();
}

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run({ ...context }, fn);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Add fields to the active context (no-op outside a context). */
export function setContext(fields: Partial<RequestContext>): void {
  const store = storage.getStore();
  if (!store) return;
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      (store as Record<string, unknown>)[key] = value;
    }
  }
}

const requestIds = new WeakMap<Request, string>();

/**
 * The request's id, stable for its whole lifetime: the active context's id,
 * else one remembered for this Request object (when the app is served
 * without withRequestContext, e.g. app.fetch in tests or adapters), else a
 * sanitized x-request-id header or a new id.
 */
export function requestIdFor(request: Request): string {
  const fromContext = storage.getStore()?.requestId;
  if (fromContext) return fromContext;
  let id = requestIds.get(request);
  if (!id) {
    id = sanitizeRequestId(request.headers.get("x-request-id")) ?? newRequestId();
    requestIds.set(request, id);
  }
  return id;
}
