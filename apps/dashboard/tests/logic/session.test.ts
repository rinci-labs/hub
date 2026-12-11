import { afterEach, describe, expect, it } from "bun:test";

import { defaultApiBase, type AuthResponse, type AuthSession } from "@/api";
import {
  loadSession,
  rememberTenant,
  restoreSession,
  signOut,
  storedToken,
  tenantKey,
  tokenKey,
} from "@/session";
import { json, stubFetch, type Captured, type FetchStub } from "./fetch-stub";

const apiBase = defaultApiBase.replace(/\/$/, "");
const meUrl = `${apiBase}/api/auth/me`;

const me = (tenant: string | null): AuthResponse => ({
  user: { id: "u1", email: "a@example.com", name: "A", role: "user" },
  auth: { method: "api_key", provider: "internal", scopes: ["emails:send"] },
  tenant: tenant ? { id: `id_${tenant}`, slug: tenant, name: tenant, role: "member" } : null,
  platformAdmin: false,
});

/*
 * Two fetches are in play: the API client (ky) calls globalThis.fetch per
 * request, which stubFetch replaces; the Better Auth client captured happy-dom's
 * fetch when it was created, so its calls are caught with happy-dom's fetch
 * interceptor instead. Both feed the same handler and the same call list, and
 * nothing reaches the network.
 */
type HappyDomSettings = { fetch: { interceptor: unknown } };
const happyDomSettings = (window as unknown as { happyDOM: { settings: HappyDomSettings } }).happyDOM.settings;
const savedInterceptor = happyDomSettings.fetch.interceptor;

let stub: FetchStub | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
  happyDomSettings.fetch.interceptor = savedInterceptor;
});

type Route = (call: Captured) => Response | Promise<Response> | undefined;

type HappyDomRequest = { url: string; method: string; headers: Headers; signal: AbortSignal; text(): Promise<string> };
type HappyDomWindow = { Response: typeof Response };

/** Answer /auth/me and the Better Auth identity routes; anything else is a 599. */
function server(route: Route): Captured[] {
  const answer = async (call: Captured) => (await route(call)) ?? new Response("unexpected", { status: 599 });
  stub = stubFetch(answer);
  const calls = stub.calls;
  happyDomSettings.fetch.interceptor = {
    async beforeAsyncRequest({ request, window }: { request: HappyDomRequest; window: HappyDomWindow }) {
      const text = await request.text().catch(() => "");
      const call: Captured = {
        url: request.url,
        method: request.method,
        headers: new Headers([...(request.headers as unknown as Iterable<[string, string]>)]),
        body: text === "" ? null : text,
        init: undefined,
        signal: request.signal ?? null,
        cache: undefined,
        credentials: undefined,
      };
      calls.push(call);
      const response = await answer(call);
      return new window.Response(await response.text(), {
        status: response.status,
        statusText: response.statusText,
        headers: [...(response.headers as unknown as Iterable<[string, string]>)],
      });
    },
  };
  return calls;
}

const isMe = (call: Captured) => call.url === meUrl;
const isIdentity = (call: Captured, name: string) => new URL(call.url).pathname === `/api/identity/${name}`;

describe("storage keys", () => {
  it("uses fixed session storage keys", () => {
    expect(tokenKey).toBe("rinci-hub-token");
    expect(tenantKey).toBe("rinci-hub-tenant");
  });

  it("storedToken reads session storage only", () => {
    expect(storedToken()).toBeNull();
    localStorage.setItem(tokenKey, "from-local");
    expect(storedToken()).toBeNull();
    sessionStorage.setItem(tokenKey, "tok");
    expect(storedToken()).toBe("tok");
  });
});

describe("rememberTenant", () => {
  const session = (tenant: string | null): AuthSession => ({
    token: "tok",
    user: me(null).user,
    scopes: [],
    method: "api_key",
    tenant: tenant ? { id: `id_${tenant}`, slug: tenant, name: tenant, role: "owner" } : null,
    platformAdmin: false,
  });

  it("stores the tenant slug (not its id)", () => {
    rememberTenant(session("acme"));
    expect(sessionStorage.getItem(tenantKey)).toBe("acme");
    expect(localStorage.getItem(tenantKey)).toBeNull();
  });

  it("forgets the tenant when the session has none", () => {
    sessionStorage.setItem(tenantKey, "acme");
    rememberTenant(session(null));
    expect(sessionStorage.getItem(tenantKey)).toBeNull();
  });
});

describe("loadSession", () => {
  it("loads /auth/me with the token and the remembered tenant", async () => {
    sessionStorage.setItem(tenantKey, "acme");
    const calls = server((call) => (isMe(call) ? json(me("acme")) : undefined));
    const session = await loadSession("tok_1");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok_1");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("acme");
    expect(session).toEqual({
      token: "tok_1",
      user: me("acme").user,
      scopes: ["emails:send"],
      method: "api_key",
      tenant: me("acme").tenant,
      platformAdmin: false,
    });
  });

  it("uses an explicit tenant over the remembered one", async () => {
    sessionStorage.setItem(tenantKey, "acme");
    const calls = server((call) => (isMe(call) ? json(me("globex")) : undefined));
    await loadSession("tok_1", "globex");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("globex");
  });

  it("uses the cookie (no authorization) and an empty token for a null token", async () => {
    const calls = server((call) => (isMe(call) ? json(me(null)) : undefined));
    const session = await loadSession(null, null);
    expect(calls[0]!.headers.has("authorization")).toBe(false);
    expect(calls[0]!.headers.has("x-tenant-id")).toBe(false);
    expect(session.token).toBe("");
  });

  it("falls back to the default tenant when the saved one fails, and forgets it", async () => {
    sessionStorage.setItem(tenantKey, "gone");
    const calls = server((call) => {
      if (!isMe(call)) return undefined;
      return call.headers.get("x-tenant-id") === "gone"
        ? json({ error: { message: "Not a member" } }, { status: 403 })
        : json(me("home"));
    });
    const session = await loadSession("tok_1");
    expect(calls.map((call) => call.headers.get("x-tenant-id"))).toEqual(["gone", null]);
    expect(session.tenant?.slug).toBe("home");
    expect(sessionStorage.getItem(tenantKey)).toBeNull();
  });

  it("throws the API error when there is no tenant to fall back from", async () => {
    const calls = server((call) => (isMe(call) ? json({ error: { message: "Invalid API key" } }, { status: 401 }) : undefined));
    await expect(loadSession("bad", null)).rejects.toThrow("Invalid API key");
    expect(calls).toHaveLength(1);
  });

  it("throws when the fallback fails too", async () => {
    sessionStorage.setItem(tenantKey, "gone");
    server((call) => (isMe(call) ? json({ error: { message: "Invalid API key" } }, { status: 401 }) : undefined));
    await expect(loadSession("bad")).rejects.toThrow("Invalid API key");
    expect(sessionStorage.getItem(tenantKey)).toBeNull();
  });
});

describe("restoreSession", () => {
  it("restores a stored token without asking Better Auth", async () => {
    sessionStorage.setItem(tokenKey, "tok_1");
    const calls = server((call) => (isMe(call) ? json(me("acme")) : undefined));
    const session = await restoreSession();
    expect(session?.token).toBe("tok_1");
    expect(calls).toHaveLength(1);
  });

  it("drops a rejected token and tenant, then tries the cookie session", async () => {
    sessionStorage.setItem(tokenKey, "expired");
    sessionStorage.setItem(tenantKey, "acme");
    const calls = server((call) => {
      if (isMe(call) && call.headers.has("authorization")) return json({ message: "expired" }, { status: 401 });
      if (isIdentity(call, "get-session")) return json(null);
      return undefined;
    });
    expect(await restoreSession()).toBeNull();
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
    expect(sessionStorage.getItem(tenantKey)).toBeNull();
    expect(calls.some((call) => isIdentity(call, "get-session"))).toBe(true);
  });

  it("loads /auth/me with the cookie when Better Auth has a session", async () => {
    const calls = server((call) => {
      if (isIdentity(call, "get-session")) {
        return json({ session: { id: "s1", userId: "u1", expiresAt: "2099-01-01T00:00:00.000Z" }, user: { id: "u1", email: "a@example.com" } });
      }
      if (isMe(call)) return json(me("acme"));
      return undefined;
    });
    const session = await restoreSession();
    expect(session?.token).toBe("");
    expect(session?.user.id).toBe("u1");
    const meCall = calls.find(isMe);
    expect(meCall?.headers.has("authorization")).toBe(false);
    expect(meCall?.credentials).toBe("include");
  });

  it("is null when Better Auth has no session", async () => {
    const calls = server((call) => (isIdentity(call, "get-session") ? json(null) : undefined));
    expect(await restoreSession()).toBeNull();
    expect(calls.some(isMe)).toBe(false);
  });

  it("is null when Better Auth cannot be reached", async () => {
    server(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await restoreSession()).toBeNull();
  });

  it("is null when the cookie session exists but /auth/me fails", async () => {
    server((call) => {
      if (isIdentity(call, "get-session")) return json({ session: { id: "s1" }, user: { id: "u1" } });
      if (isMe(call)) return json({ message: "no" }, { status: 401 });
      return undefined;
    });
    expect(await restoreSession()).toBeNull();
  });
});

describe("signOut", () => {
  it("clears the stored token and tenant and signs out of Better Auth", async () => {
    sessionStorage.setItem(tokenKey, "tok");
    sessionStorage.setItem(tenantKey, "acme");
    const calls = server((call) => (isIdentity(call, "sign-out") ? json({ success: true }) : undefined));
    await signOut();
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
    expect(sessionStorage.getItem(tenantKey)).toBeNull();
    const signOutCall = calls.find((call) => isIdentity(call, "sign-out"));
    expect(signOutCall?.method).toBe("POST");
    expect(signOutCall?.url.startsWith(apiBase)).toBe(true);
  });

  it("still resolves when Better Auth is unreachable", async () => {
    sessionStorage.setItem(tokenKey, "tok");
    server(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(signOut()).resolves.toBeUndefined();
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
  });
});
