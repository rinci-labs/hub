/**
 * A recording stand-in for `globalThis.fetch`. Every test that installs one
 * must call `restore()` (usually in afterEach) so no stub leaks into other
 * test files, which share the same process.
 */
export type Captured = {
  url: string;
  method: string;
  headers: Headers;
  /** Request body as text, null when there was none. */
  body: string | null;
  init: RequestInit | undefined;
  signal: AbortSignal | null;
  cache: string | undefined;
  credentials: string | undefined;
};

export type Handler = (call: Captured, index: number) => Response | Promise<Response>;

export type FetchStub = {
  calls: Captured[];
  restore(): void;
};

let active: (() => void) | null = null;

export function stubFetch(handler: Handler): FetchStub {
  active?.();
  const original = globalThis.fetch;
  const calls: Captured[] = [];
  const stub = async (input: RequestInfo | URL, init?: RequestInit) => {
    let call: Captured;
    if (input instanceof Request) {
      const text = await input.clone().text();
      call = {
        url: input.url,
        method: input.method,
        headers: new Headers(input.headers),
        body: text === "" ? null : text,
        init,
        signal: input.signal ?? null,
        cache: input.cache,
        credentials: input.credentials,
      };
    } else {
      const body = init?.body;
      call = {
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        headers: new Headers(init?.headers),
        body: body === undefined || body === null ? null : String(body),
        init,
        signal: init?.signal ?? null,
        cache: init?.cache,
        credentials: init?.credentials,
      };
    }
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  globalThis.fetch = stub as unknown as typeof fetch;
  const restore = () => {
    if (globalThis.fetch === (stub as unknown as typeof fetch)) globalThis.fetch = original;
    if (active === restore) active = null;
  };
  active = restore;
  return { calls, restore };
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

/** Path plus query of a captured URL, e.g. "/api/dashboard?scope=mine". */
export function pathOf(call: Captured): string {
  const url = new URL(call.url, "http://localhost:5173/");
  return url.pathname + url.search;
}
