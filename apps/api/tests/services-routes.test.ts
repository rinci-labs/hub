import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { resetEnvForTests } from "../src/config/env";
import { logger } from "../src/libs/logger";
import { useOutboundResolverForTests } from "../src/libs/outbound";
import { useRedisClientForTests } from "../src/libs/redis";
import { SecretBox } from "../src/libs/secrets";
import { AuthRepository } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole } from "../src/modules/auth/types";
import { SERVICE_PRESETS } from "../src/modules/services/catalog";
import { ServiceAccountRepository, type DbServiceAccount } from "../src/modules/services/repository";
import { serviceAccountSecretAad } from "../src/modules/services/service";
import { UsageMeter, type UsageInput } from "../src/modules/usage/meter";

/**
 * The /api/services routes of the real app, driven in-process with
 * app.handle() (no port is opened). AuthManager.authenticate is replaced so a
 * request carrying an authorization header acts as `caller`; the repository,
 * usage meter and upstream fetch are stubs.
 */

const SECRET_KEY = "services-routes-test-secret-key-0123456789";
const box = new SecretBox(SECRET_KEY);
const TENANT = "22222222-2222-4222-8222-222222222222";

const savedEnv = new Map<string, string | undefined>();
function setEnv(vars: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(vars)) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
}
function restoreEnv() {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetEnvForTests();
}

const realFetch = globalThis.fetch;
const originalRepository = { ...ServiceAccountRepository };
const originalAuthenticate = AuthManager.authenticate;
const originalRecordUsage = AuthRepository.recordUsage;
const originalRecordLog = AuthRepository.recordLog;
const originalMeter = UsageMeter.record;
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };

let caller: AuthContext;
let table: DbServiceAccount[] = [];
let usage: UsageInput[] = [];
let upstream: Array<{ url: string; method: string; headers: Headers; body: Uint8Array | null }> = [];

function as(options: { method?: AuthContext["method"]; role?: TenantRole; scopes?: AuthScope[] } = {}): AuthContext {
  return {
    user: { id: "user-1", email: "a@acme.test", role: "user" },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant: { id: TENANT, slug: "acme", name: "Acme", role: options.role ?? "admin", settings: {} },
  };
}

function seed(input: Partial<DbServiceAccount> = {}): DbServiceAccount {
  const id = input.id ?? crypto.randomUUID();
  const row: DbServiceAccount = {
    id,
    tenantId: TENANT,
    service: "firecrawl",
    name: "main",
    priority: 0,
    enabled: true,
    config: {},
    secretCiphertext: box.encrypt("sk-account", serviceAccountSecretAad(TENANT, id)),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...input,
  };
  table.push(row);
  return row;
}

const AUTH = { authorization: "Bearer hub_test_caller" };

function call(method: string, path: string, init: { headers?: Record<string, string>; body?: RequestInit["body"]; json?: unknown } = {}) {
  const headers: Record<string, string> = { ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  return app.handle(new Request(`http://localhost/api/services${path}`, { method, headers, body }));
}

beforeAll(() => {
  setEnv({ TENANT_SECRET_KEY: SECRET_KEY });
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
  logger.debug = (() => {}) as typeof logger.debug;
});

afterAll(() => {
  restoreEnv();
  Object.assign(logger, originalLogger);
});

beforeEach(() => {
  caller = as();
  table = [];
  usage = [];
  upstream = [];
  useRedisClientForTests(null);
  useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
  AuthManager.authenticate = async (request: Request) => (request.headers.get("authorization") ? caller : null);
  AuthRepository.recordUsage = async () => {};
  AuthRepository.recordLog = async () => {};
  UsageMeter.record = async (input) => {
    usage.push(input);
  };
  ServiceAccountRepository.list = async (tenantId) => table.filter((row) => row.tenantId === tenantId);
  ServiceAccountRepository.listEnabled = async (tenantId, service) =>
    table.filter((row) => row.tenantId === tenantId && row.service === service && row.enabled);
  ServiceAccountRepository.find = async (tenantId, id) =>
    table.find((row) => row.tenantId === tenantId && row.id === id) ?? null;
  ServiceAccountRepository.create = async (input) => {
    const row = { ...input, createdAt: new Date(), updatedAt: new Date() };
    table.push(row);
    return row;
  };
  ServiceAccountRepository.update = async (tenantId, id, patch) => {
    const row = table.find((entry) => entry.tenantId === tenantId && entry.id === id);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: new Date() });
    return row;
  };
  ServiceAccountRepository.remove = async (tenantId, id) => {
    const before = table.length;
    table = table.filter((row) => !(row.tenantId === tenantId && row.id === id));
    return table.length < before;
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    upstream.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ? new Uint8Array(init.body as ArrayBuffer) : null,
    });
    return new Response('{"from":"upstream"}', {
      status: 201,
      headers: { "content-type": "application/json", "set-cookie": "u=1" },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(ServiceAccountRepository, originalRepository);
  AuthManager.authenticate = originalAuthenticate;
  AuthRepository.recordUsage = originalRecordUsage;
  AuthRepository.recordLog = originalRecordLog;
  UsageMeter.record = originalMeter;
  useRedisClientForTests(undefined);
  useOutboundResolverForTests(null);
});

describe("services routes: authentication", () => {
  it("answer 401 without credentials, and never reach the upstream", async () => {
    seed();
    const requests: Array<[string, string, unknown?]> = [
      ["GET", "/catalog"],
      ["GET", "/accounts"],
      ["POST", "/accounts", { service: "firecrawl", name: "x", secret: "sk" }],
      ["PATCH", `/accounts/${crypto.randomUUID()}`, { priority: 1 }],
      ["DELETE", `/accounts/${crypto.randomUUID()}`],
      ["GET", "/firecrawl/v1/scrape"],
      ["POST", "/firecrawl/v1/scrape", { url: "https://example.com" }],
    ];
    for (const [method, path, json] of requests) {
      const response = await call(method, path, { json });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
    }
    expect(upstream).toHaveLength(0);
    expect(table).toHaveLength(1);
  });

  it("need the user scope for catalog and account routes", async () => {
    caller = as({ method: "api_key", scopes: ["services:invoke"] });
    for (const [method, path] of [["GET", "/catalog"], ["GET", "/accounts"]] as const) {
      const response = await call(method, path, { headers: AUTH });
      expect(response.status).toBe(403);
    }
  });
});

describe("GET /api/services/catalog", () => {
  it("lists the presets", async () => {
    const response = await call("GET", "/catalog", { headers: AUTH });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { services: Array<{ id: string }> };
    expect(body.services.map((service) => service.id)).toEqual(SERVICE_PRESETS.map((preset) => preset.id));
  });
});

describe("/api/services/accounts", () => {
  it("lists the tenant's accounts without keys", async () => {
    seed({ name: "first" });
    caller = as({ role: "member" });

    const response = await call("GET", "/accounts", { headers: AUTH });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { accounts: Array<Record<string, unknown>> };
    expect(body.accounts).toHaveLength(1);
    expect(body.accounts[0]).toMatchObject({ name: "first", baseUrl: "https://api.firecrawl.dev", hasSecret: true });
    expect(JSON.stringify(body)).not.toContain("secretCiphertext");
  });

  it("creates an account and never echoes the key", async () => {
    const response = await call("POST", "/accounts", {
      headers: AUTH,
      json: { service: "tavily", name: "Main key", secret: "sk-created" },
    });

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("sk-created");
    expect(JSON.parse(text)).toMatchObject({
      service: "tavily",
      name: "Main key",
      priority: 0,
      enabled: true,
      baseUrl: "https://api.tavily.com",
      authType: "bearer",
      hasSecret: true,
    });
    expect(table).toHaveLength(1);
  });

  it("validates the body: a reserved slug or unknown config key is a 400", async () => {
    for (const json of [
      { service: "accounts", name: "x", secret: "sk" },
      { service: "acme", name: "x", secret: "sk", config: { baseUrl: "https://a.dev", extra: 1 } },
      { service: "acme", name: "x" },
    ]) {
      const response = await call("POST", "/accounts", { headers: AUTH, json });
      expect(response.status).toBe(400);
    }
    expect(table).toHaveLength(0);
  });

  it("answers 400 for a custom service without a base URL", async () => {
    const response = await call("POST", "/accounts", {
      headers: AUTH,
      json: { service: "acme", name: "x", secret: "sk" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("has no preset") });
  });

  it("answers 403 to a tenant member", async () => {
    caller = as({ role: "member" });
    const response = await call("POST", "/accounts", {
      headers: AUTH,
      json: { service: "tavily", name: "x", secret: "sk" },
    });
    expect(response.status).toBe(403);
    expect(table).toHaveLength(0);
  });

  it("answers 409 for a duplicate name", async () => {
    ServiceAccountRepository.create = async () => {
      throw Object.assign(new Error("duplicate"), { code: "23505" });
    };
    const response = await call("POST", "/accounts", {
      headers: AUTH,
      json: { service: "tavily", name: "dupe", secret: "sk" },
    });
    expect(response.status).toBe(409);
  });

  it("updates an account", async () => {
    const row = seed();
    const response = await call("PATCH", `/accounts/${row.id}`, { headers: AUTH, json: { priority: 4, enabled: false } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: row.id, priority: 4, enabled: false, name: "main" });
  });

  it("answers 400 for a non-UUID id and 404 for a missing account", async () => {
    const bad = await call("PATCH", "/accounts/not-a-uuid", { headers: AUTH, json: { priority: 1 } });
    expect(bad.status).toBe(400);
    const missing = await call("PATCH", `/accounts/${crypto.randomUUID()}`, { headers: AUTH, json: { priority: 1 } });
    expect(missing.status).toBe(404);
  });

  it("deletes an account, then answers 404 for it", async () => {
    const row = seed();
    const deleted = await call("DELETE", `/accounts/${row.id}`, { headers: AUTH });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });
    expect(table).toHaveLength(0);

    const again = await call("DELETE", `/accounts/${row.id}`, { headers: AUTH });
    expect(again.status).toBe(404);
  });
});

describe("/api/services/:service/*", () => {
  it("forwards the path, query and raw body to the account's service", async () => {
    seed();
    const body = '{"url":"https://example.com","formats":["markdown"]}';

    const response = await call("POST", "/firecrawl/v1/scrape?mode=fast&x=1", {
      headers: { ...AUTH, "content-type": "application/json", cookie: "session=1", "x-request-id": "trace-svc-1" },
      body,
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ from: "upstream" });
    expect(response.headers.get("x-hub-service")).toBe("firecrawl");
    expect(response.headers.get("x-hub-service-account")).toBe("main");
    expect(response.headers.get("x-hub-attempts")).toBe("1");
    expect(response.headers.get("set-cookie")).toBeNull();

    expect(upstream).toHaveLength(1);
    expect(upstream[0]?.url).toBe("https://api.firecrawl.dev/v1/scrape?mode=fast&x=1");
    expect(upstream[0]?.method).toBe("POST");
    expect(new TextDecoder().decode(upstream[0]?.body ?? new Uint8Array())).toBe(body);
    expect(upstream[0]?.headers.get("authorization")).toBe("Bearer sk-account");
    expect(upstream[0]?.headers.get("cookie")).toBeNull();
    expect(upstream[0]?.headers.get("x-request-id")).toBeNull();
    expect(usage[0]).toMatchObject({ kind: "service", provider: "firecrawl", model: "main", requestId: "trace-svc-1" });
  });

  it("serves every method on the wildcard route", async () => {
    seed();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await call(method, "/firecrawl/v2/crawl/abc", { headers: AUTH });
      expect(response.status).toBe(201);
    }
    expect(upstream.map((entry) => `${entry.method} ${new URL(entry.url).pathname}`)).toEqual([
      "GET /v2/crawl/abc",
      "PUT /v2/crawl/abc",
      "PATCH /v2/crawl/abc",
      "DELETE /v2/crawl/abc",
    ]);
  });

  it("answers 404 with a clear message when the tenant has no account", async () => {
    const response = await call("GET", "/tavily/search", { headers: AUTH });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: 'No enabled account for service "tavily"' });
    expect(upstream).toHaveLength(0);
  });

  it("answers 403 to an API key without services:invoke", async () => {
    seed();
    caller = as({ method: "api_key", role: "owner", scopes: ["user"] });
    const response = await call("GET", "/firecrawl/v1/x", { headers: AUTH });
    expect(response.status).toBe(403);
    expect(upstream).toHaveLength(0);
  });

  it("answers 400 for a path traversal that survives URL parsing", async () => {
    seed();
    const response = await call("GET", "/firecrawl/v1/..%5Cadmin", { headers: AUTH });
    expect(response.status).toBe(400);
    expect(upstream).toHaveLength(0);
  });

  it("never forwards a dot-segment path: the URL parser folds it before routing", async () => {
    seed();
    // %2e%2e is a ".." segment to the WHATWG URL parser, so this becomes
    // /api/services/admin and matches no route.
    const response = await call("GET", "/firecrawl/v1/%2e%2e/%2e%2e/admin", { headers: AUTH });
    expect(response.status).toBe(404);
    expect(upstream).toHaveLength(0);
  });

  it("answers 502 when no account can take the request", async () => {
    seed();
    globalThis.fetch = (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const response = await call("GET", "/firecrawl/v1/x", { headers: AUTH });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringContaining("main: connect ECONNREFUSED"),
    });
  });
});
