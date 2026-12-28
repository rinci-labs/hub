/**
 * Helpers for the sign-in tests: the public auth config, a fake Turnstile
 * (`window.turnstile`, so the real script is never loaded), and a fetch stub
 * that also records request headers (the Turnstile token travels in one).
 */
import { mock } from "bun:test";
import { act } from "@testing-library/react";

import type { AuthConfig } from "@/auth-config";
import type { TurnstileApi } from "@/components/turnstile";
import { stubFetch, type FetchHandler } from "./helpers";

/** Everything on, sign-up open, verification required, no Turnstile. */
export function makeAuthConfig(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    appName: "Rinci Hub",
    methods: { emailPassword: true, google: true, github: true },
    signUp: true,
    needsSetup: false,
    firstUserBecomesAdmin: false,
    requireEmailVerification: true,
    allowedEmailDomains: [],
    twoFactor: false,
    keySignIn: true,
    turnstileSiteKey: null,
    ...overrides,
  };
}

export const path = (call: { url: string }) => new URL(call.url).pathname;

type RenderOptions = Parameters<TurnstileApi["render"]>[1];
type Widget = { id: string; container: HTMLElement; options: RenderOptions; removed: boolean };

/**
 * Install a fake `window.turnstile`. `solve()` passes the check on the newest
 * live widget, `expire()` and `fail()` call its other callbacks.
 */
export function fakeTurnstile() {
  const widgets: Widget[] = [];
  const live = () => {
    const widget = widgets.filter((item) => !item.removed).at(-1);
    if (!widget) throw new Error("no Turnstile widget rendered");
    return widget;
  };
  const api = {
    render: mock((container: HTMLElement, options: RenderOptions) => {
      const widget = { id: `widget-${widgets.length + 1}`, container, options, removed: false };
      widgets.push(widget);
      return widget.id;
    }),
    reset: mock((_id?: string) => {}),
    remove: mock((id?: string) => {
      for (const widget of widgets) if (widget.id === id) widget.removed = true;
    }),
  };
  window.turnstile = api;
  return {
    api,
    widgets,
    live,
    solve: (token = "turnstile-token") => act(() => live().options.callback?.(token)),
    expire: () => act(() => live().options["expired-callback"]?.()),
    fail: () => act(() => void live().options["error-callback"]?.("110200")),
    restore: () => {
      delete window.turnstile;
    },
  };
}

/** `stubFetch` from ./helpers, plus the headers of every request in `headersFor(pathSuffix)`. */
export function stubFetchWithHeaders(handler: FetchHandler) {
  const stub = stubFetch(handler);
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const headers = new Headers(init?.headers ?? request?.headers);
    seen.push({ url: request ? request.url : String(input), headers: Object.fromEntries(headers.entries()) });
    return answer(input, init);
  }) as typeof fetch;
  return {
    calls: stub.calls,
    restore: stub.restore,
    /** Headers of the last request whose path ends with `suffix`. */
    headersFor(suffix: string): Record<string, string> | undefined {
      return seen.filter((entry) => path(entry).endsWith(suffix)).at(-1)?.headers;
    },
  };
}
