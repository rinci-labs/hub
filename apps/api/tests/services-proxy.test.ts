import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../src/db/schema";
import { AppError } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import { useOutboundResolverForTests } from "../src/libs/outbound";
import { useRedisClientForTests } from "../src/libs/redis";
import { SecretBox } from "../src/libs/secrets";
import { AuthRepository } from "../src/modules/auth/repository";
import type { AuthContext, AuthScope, TenantRole } from "../src/modules/auth/types";
import { ServiceAccountRepository, type DbServiceAccount } from "../src/modules/services/repository";
import { serviceAccountSecretAad, ServiceGateway } from "../src/modules/services/service";
import { TenantQuota } from "../src/modules/tenants/quota";
import { UsageMeter, type UsageInput } from "../src/modules/usage/meter";

/**
 * ServiceGateway.proxy with the database, Redis, DNS, usage meter and the
 * network all replaced: repository methods are swapped on the exported
 * object (as tests/tenancy.test.ts does), rate limits fall back to memory,
 * and globalThis.fetch is a stub that records every upstream call.
 */

const SECRET_KEY = "services-proxy-test-secret-key-0123456789";
const box = new SecretBox(SECRET_KEY);

// ---------------------------------------------------------------------------
// env
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// stubs
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const original = {
  listEnabled: ServiceAccountRepository.listEnabled,
  record: UsageMeter.record,
  consumeServiceRequest: TenantQuota.consumeServiceRequest,
  recordLog: AuthRepository.recordLog,
  info: logger.info,
  warn: logger.warn,
  error: logger.error,
};

let rows: DbServiceAccount[] = [];
let usage: UsageInput[] = [];
let listCalls = 0;

type Call = {
  url: URL;
  method: string;
  headers: Headers;
  body: Uint8Array | null;
  redirect: RequestInit["redirect"];
  signal: AbortSignal | undefined;
};
let calls: Call[] = [];

/** Answer upstream calls by host name ("a" for https://a.example.com). */
type Answer = Response | Error | ((call: Call) => Response | Error);
function stubUpstream(answers: Record<string, Answer | Answer[]>) {
  const seen = new Map<string, number>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ? new Uint8Array(init.body as ArrayBuffer) : null,
      redirect: init?.redirect,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const key = url.hostname.split(".")[0] ?? url.hostname;
    const configured = answers[key] ?? answers[url.hostname];
    if (!configured) throw new Error(`unexpected upstream ${url.hostname}`);
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const answer = Array.isArray(configured) ? configured[Math.min(index, configured.length - 1)]! : configured;
    const result = typeof answer === "function" ? answer(call) : answer;
    if (result instanceof Error) throw result;
    // A Response body can be read once; hand out a copy so arrays can repeat.
    return result.clone();
  }) as unknown as typeof fetch;
}

const hostsCalled = () => calls.map((call) => call.url.hostname.split(".")[0]);

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const newTenantId = () => crypto.randomUUID();

function auth(
  tenantId: string,
  options: { method?: AuthContext["method"]; role?: TenantRole; scopes?: AuthScope[]; settings?: TenantSettings } = {},
): AuthContext {
  return {
    user: { id: "user-1", email: "a@acme.test", role: "user" },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant: {
      id: tenantId,
      slug: "acme",
      name: "Acme",
      role: options.role ?? "admin",
      settings: options.settings ?? {},
    },
  };
}

function account(
  tenantId: string,
  name: string,
  options: {
    priority?: number;
    service?: string;
    config?: DbServiceAccount["config"];
    secret?: string;
    ciphertext?: string;
  } = {},
): DbServiceAccount {
  const id = crypto.randomUUID();
  const row: DbServiceAccount = {
    id,
    tenantId,
    service: options.service ?? "acme",
    name,
    priority: options.priority ?? 0,
    enabled: true,
    config: options.config ?? { baseUrl: `https://${name}.example.com/api` },
    secretCiphertext:
      options.ciphertext ?? box.encrypt(options.secret ?? `key-${name}`, serviceAccountSecretAad(tenantId, id)),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };
  rows.push(row);
  return row;
}

function request(method: string, init: { query?: string; headers?: RequestInit["headers"]; body?: RequestInit["body"]; signal?: AbortSignal } = {}) {
  return new Request(`http://hub.test/api/services/acme/v1/run${init.query ?? ""}`, {
    method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
}

const ok = (body = "ok", init: ResponseInit = {}) => new Response(body, { status: 200, ...init });
const status = (code: number, body = `status ${code}`, headers: Record<string, string> = {}) =>
  new Response(body, { status: code, headers });

async function proxyError(promise: Promise<Response>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected the proxy call to fail");
}

beforeAll(() => {
  setEnv({
    SERVICE_KEY: process.env.SERVICE_KEY ?? "change-this-to-a-long-random-secret",
    TENANT_SECRET_KEY: SECRET_KEY,
  });
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
});

afterAll(() => {
  restoreEnv();
  logger.info = original.info;
  logger.warn = original.warn;
  logger.error = original.error;
});

beforeEach(() => {
  rows = [];
  usage = [];
  calls = [];
  listCalls = 0;
  useRedisClientForTests(null);
  // Every host name is public unless a test says otherwise.
  useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
  ServiceAccountRepository.listEnabled = async (tenantId, service) => {
    listCalls += 1;
    return rows.filter((row) => row.tenantId === tenantId && row.service === service && row.enabled);
  };
  UsageMeter.record = async (input) => {
    usage.push(input);
  };
  AuthRepository.recordLog = async () => {};
});

afterEach(() => {
  globalThis.fetch = realFetch;
  useRedisClientForTests(undefined);
  useOutboundResolverForTests(null);
  ServiceAccountRepository.listEnabled = original.listEnabled;
  UsageMeter.record = original.record;
  TenantQuota.consumeServiceRequest = original.consumeServiceRequest;
  AuthRepository.recordLog = original.recordLog;
});

// ---------------------------------------------------------------------------
// account order
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: account order", () => {
  it("tries the lowest priority number first", async () => {
    const tenantId = newTenantId();
    account(tenantId, "late", { priority: 5 });
    account(tenantId, "early", { priority: 0 });
    stubUpstream({ late: ok("late"), early: ok("early") });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("early");
    expect(hostsCalled()).toEqual(["early"]);
    expect(response.headers.get("x-hub-service-account")).toBe("early");
    expect(response.headers.get("x-hub-attempts")).toBe("1");
    expect(response.headers.get("x-hub-service")).toBe("acme");
  });

  it("rotates accounts that share a priority across calls", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    account(tenantId, "b");
    account(tenantId, "c", { priority: 9 });
    stubUpstream({ a: ok(), b: ok(), c: ok() });

    const answered: Array<string | null> = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
      answered.push(response.headers.get("x-hub-service-account"));
    }

    expect(answered).toEqual(["a", "b", "a", "b"]);
    expect(hostsCalled()).not.toContain("c");
  });

  it("keeps a separate rotation per tenant", async () => {
    const first = newTenantId();
    const second = newTenantId();
    for (const tenantId of [first, second]) {
      account(tenantId, "a");
      account(tenantId, "b");
    }
    stubUpstream({ a: ok(), b: ok() });

    await ServiceGateway.proxy(auth(first), "acme", "v1/run", request("GET"));
    const other = await ServiceGateway.proxy(auth(second), "acme", "v1/run", request("GET"));

    expect(other.headers.get("x-hub-service-account")).toBe("a");
  });
});

// ---------------------------------------------------------------------------
// failover
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: failover", () => {
  it("moves to the next account after a 429 and reports the attempts", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: status(429, "slow down", { "retry-after": "7" }), b: ok("from b") });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("POST", { body: "{}" }));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("from b");
    expect(hostsCalled()).toEqual(["a", "b"]);
    expect(response.headers.get("x-hub-service-account")).toBe("b");
    expect(response.headers.get("x-hub-attempts")).toBe("2");
    expect(response.headers.get("x-hub-service")).toBe("acme");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer key-a");
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer key-b");
  });

  for (const code of [401, 402, 403]) {
    it(`fails over on ${code} even for POST`, async () => {
      const tenantId = newTenantId();
      account(tenantId, "a", { priority: 0 });
      account(tenantId, "b", { priority: 1 });
      stubUpstream({ a: status(code), b: ok() });

      const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("POST", { body: "x" }));

      expect(response.status).toBe(200);
      expect(response.headers.get("x-hub-service-account")).toBe("b");
      expect(response.headers.get("x-hub-attempts")).toBe("2");
    });
  }

  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    it(`fails over on a 5xx for ${method}`, async () => {
      const tenantId = newTenantId();
      account(tenantId, "a", { priority: 0 });
      account(tenantId, "b", { priority: 1 });
      stubUpstream({ a: status(503), b: ok() });

      const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request(method));

      expect(response.status).toBe(200);
      expect(hostsCalled()).toEqual(["a", "b"]);
    });
  }

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    it(`returns a 5xx as is for ${method} instead of repeating it`, async () => {
      const tenantId = newTenantId();
      account(tenantId, "a", { priority: 0 });
      account(tenantId, "b", { priority: 1 });
      stubUpstream({ a: status(500, "boom"), b: ok() });

      const response = await ServiceGateway.proxy(
        auth(tenantId),
        "acme",
        "v1/run",
        request(method, method === "DELETE" ? {} : { body: "x" }),
      );

      expect(response.status).toBe(500);
      expect(await response.text()).toBe("boom");
      expect(hostsCalled()).toEqual(["a"]);
      expect(response.headers.get("x-hub-attempts")).toBe("1");
    });
  }

  it("does not fail over on other 4xx answers", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: status(404, "no such thing"), b: ok() });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(404);
    expect(hostsCalled()).toEqual(["a"]);
  });

  it("returns the last account's error response as is", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({
      a: status(429, "a is busy"),
      b: new Response('{"error":"b is busy"}', {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "30", "x-ratelimit-remaining": "0" },
      }),
    });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "b is busy" });
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("retry-after")).toBe("30");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(response.headers.get("x-hub-service-account")).toBe("b");
    expect(response.headers.get("x-hub-attempts")).toBe("2");
  });

  it("returns a single account's rejection without retrying it", async () => {
    const tenantId = newTenantId();
    account(tenantId, "only");
    stubUpstream({ only: status(401, "bad key") });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("bad key");
    expect(calls).toHaveLength(1);
  });

  it("fails over after a network error for GET", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: new TypeError("connect ECONNREFUSED"), b: ok("b") });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-hub-service-account")).toBe("b");
    expect(response.headers.get("x-hub-attempts")).toBe("2");
  });

  it("stops with a 502 after a network error for POST, since the service may have acted", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: new TypeError("connect ECONNREFUSED"), b: ok() });

    const error = await proxyError(
      ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("POST", { body: "{}" })),
    );

    expect(error.statusCode).toBe(502);
    expect(error.message).toContain("a: connect ECONNREFUSED");
    expect(error.message).not.toContain("b:");
    expect(hostsCalled()).toEqual(["a"]);
  });

  it("gives a 502 naming each account's reason when every account fails", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    const timeout = new Error("The operation timed out.");
    timeout.name = "TimeoutError";
    stubUpstream({ a: new TypeError("socket hang up"), b: timeout });

    const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET")));

    expect(error.statusCode).toBe(502);
    expect(error.message).toBe('No account of "acme" could take the request (a: socket hang up; b: timed out)');
  });

  it("lists skipped accounts in the 502 too", async () => {
    const tenantId = newTenantId();
    account(tenantId, "nobase", { config: {} });
    account(tenantId, "broken", { priority: 1, ciphertext: "v1.bad.bad.bad" });
    account(tenantId, "down", { priority: 2 });
    stubUpstream({ down: new TypeError("connection reset") });

    const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET")));

    expect(error.statusCode).toBe(502);
    expect(error.message).toContain("nobase: no base URL configured");
    expect(error.message).toContain("broken: stored key could not be decrypted");
    expect(error.message).toContain("down: connection reset");
    expect(hostsCalled()).toEqual(["down"]);
  });

  it("rethrows when the caller aborted the request instead of failing over", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    const controller = new AbortController();
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    stubUpstream({
      a: () => {
        controller.abort();
        return aborted;
      },
      b: ok(),
    });

    await expect(
      ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET", { signal: controller.signal })),
    ).rejects.toBe(aborted);
    expect(hostsCalled()).toEqual(["a"]);
  });
});

// ---------------------------------------------------------------------------
// cooldowns
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: cooldowns", () => {
  it("tries an account that was turned away last, until it has rested", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: [status(429, "busy", { "retry-after": "60" }), ok("a")], b: ok("b") });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    calls = [];
    const second = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(hostsCalled()).toEqual(["b"]);
    expect(second.headers.get("x-hub-service-account")).toBe("b");
  });

  it("still tries a resting account when every other account fails", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: [status(401, "bad key"), ok("a again")], b: [ok("b"), status(503)] });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    calls = [];
    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(hostsCalled()).toEqual(["b", "a"]);
    expect(await response.text()).toBe("a again");
  });

  it("clears an account's cooldown once it answers successfully", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    account(tenantId, "c", { priority: 2 });
    stubUpstream({
      a: [status(429, "busy", { "retry-after": "60" }), ok("a recovered"), ok("a first again")],
      b: [ok("b"), status(503), ok("b")],
      c: [status(503), ok("c")],
    });

    // 1: a is rate limited, b answers; a now rests.
    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    // 2: b and c fail (5xx, no cooldown), so resting a is tried last and succeeds.
    calls = [];
    const recovered = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    expect(hostsCalled()).toEqual(["b", "c", "a"]);
    expect(await recovered.text()).toBe("a recovered");
    // 3: a's success cleared its cooldown, so it is back in first place.
    calls = [];
    const third = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    expect(hostsCalled()).toEqual(["a"]);
    expect(await third.text()).toBe("a first again");
  });

  it("does not rest an account after a 5xx", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: [status(502), ok("a")], b: ok("b") });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    calls = [];
    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(hostsCalled()).toEqual(["a"]);
  });
});

// ---------------------------------------------------------------------------
// secrets
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: account keys", () => {
  it("skips an account whose key cannot be decrypted", async () => {
    const tenantId = newTenantId();
    const broken = account(tenantId, "broken", { priority: 0 });
    // Sealed for another tenant: the AAD no longer matches.
    broken.secretCiphertext = box.encrypt("stolen", serviceAccountSecretAad(newTenantId(), broken.id));
    account(tenantId, "good", { priority: 1, secret: "sk-good" });
    stubUpstream({ good: ok() });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.status).toBe(200);
    expect(hostsCalled()).toEqual(["good"]);
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer sk-good");
    expect(response.headers.get("x-hub-attempts")).toBe("2");
    expect(usage[0]?.metadata).toMatchObject({
      attempts: [
        { account: "broken", status: null, error: "stored key could not be decrypted" },
        { account: "good", status: 200 },
      ],
    });
  });

  it("sends the key the way the account is configured", async () => {
    const tenantId = newTenantId();
    account(tenantId, "q", {
      config: { baseUrl: "https://q.example.com", authType: "query", authName: "token" },
      secret: "sk-query",
    });
    stubUpstream({ q: ok() });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET", { query: "?a=1" }));

    expect(calls[0]?.url.searchParams.get("token")).toBe("sk-query");
    expect(calls[0]?.url.searchParams.get("a")).toBe("1");
    expect(calls[0]?.headers.get("authorization")).toBeNull();
  });

  it("uses the preset's base URL and header for a known service", async () => {
    const tenantId = newTenantId();
    account(tenantId, "main", { service: "exa", config: {}, secret: "sk-exa" });
    stubUpstream({ api: ok() });

    await ServiceGateway.proxy(auth(tenantId), "exa", "search", request("POST", { body: "{}" }));

    expect(calls[0]?.url.toString()).toBe("https://api.exa.ai/search");
    expect(calls[0]?.headers.get("x-api-key")).toBe("sk-exa");
  });

  it("answers 503 when TENANT_SECRET_KEY is not configured", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });
    setEnv({ TENANT_SECRET_KEY: undefined });
    try {
      const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET")));
      expect(error.statusCode).toBe(503);
      expect(error.message).toContain("TENANT_SECRET_KEY");
      expect(calls).toHaveLength(0);
    } finally {
      setEnv({ TENANT_SECRET_KEY: SECRET_KEY });
    }
  });
});

// ---------------------------------------------------------------------------
// request and response forwarding
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: forwarding", () => {
  it("forwards the body intact, and the same bytes reach the next account", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: status(429), b: ok() });
    // Not valid UTF-8: any text round trip would change these bytes.
    const bytes = new Uint8Array([0, 1, 2, 0xff, 0xfe, 0x80, 0x7f, 10, 13, 0xc3, 0x28]);

    await ServiceGateway.proxy(
      auth(tenantId),
      "acme",
      "v1/run",
      request("POST", { body: bytes, headers: { "content-type": "application/octet-stream" } }),
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.body).toEqual(bytes);
    expect(calls[1]?.body).toEqual(bytes);
    expect(calls[1]?.headers.get("content-type")).toBe("application/octet-stream");
    expect(calls.every((call) => call.method === "POST")).toBe(true);
  });

  it("sends no body for GET and an empty POST", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));
    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("POST"));

    expect(calls.map((call) => call.body)).toEqual([null, null]);
  });

  describe("body size limit", () => {
    beforeAll(() => setEnv({ SERVICE_MAX_BODY_BYTES: "1024" }));
    afterAll(() => setEnv({ SERVICE_MAX_BODY_BYTES: savedEnv.get("SERVICE_MAX_BODY_BYTES") }));

    it("answers 413 from the declared content-length before reading the body", async () => {
      const tenantId = newTenantId();
      account(tenantId, "a");
      stubUpstream({ a: ok() });

      const error = await proxyError(
        ServiceGateway.proxy(
          auth(tenantId),
          "acme",
          "v1/run",
          request("POST", { body: "small", headers: { "content-length": "5000" } }),
        ),
      );

      expect(error.statusCode).toBe(413);
      expect(error.message).toBe("Request body is larger than 1024 bytes");
      expect(calls).toHaveLength(0);
    });

    it("answers 413 from the actual size when no length is declared", async () => {
      const tenantId = newTenantId();
      account(tenantId, "a");
      stubUpstream({ a: ok() });
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(600));
          controller.enqueue(new Uint8Array(600));
          controller.close();
        },
      });
      const body = new Request("http://hub.test/api/services/acme/v1/run", {
        method: "POST",
        body: stream,
        duplex: "half",
      } as RequestInit);
      expect(body.headers.get("content-length")).toBeNull();

      const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", body));

      expect(error.statusCode).toBe(413);
      expect(calls).toHaveLength(0);
    });

    it("accepts a body of exactly the limit", async () => {
      const tenantId = newTenantId();
      account(tenantId, "a");
      stubUpstream({ a: ok() });

      const response = await ServiceGateway.proxy(
        auth(tenantId),
        "acme",
        "v1/run",
        request("POST", { body: new Uint8Array(1024) }),
      );

      expect(response.status).toBe(200);
      expect(calls[0]?.body?.byteLength).toBe(1024);
    });
  });

  it("returns no body for HEAD", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok("should not be returned", { headers: { "x-total": "3" } }) });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("HEAD"));

    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(await response.text()).toBe("");
    expect(response.headers.get("x-total")).toBe("3");
    expect(calls[0]?.method).toBe("HEAD");
    expect(calls[0]?.body).toBeNull();
  });

  it("keeps the query string and joins the path under the base URL", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    await ServiceGateway.proxy(
      auth(tenantId),
      "acme",
      "v1/search/items",
      request("GET", { query: "?q=a%20b&tag=x&tag=y" }),
    );

    expect(calls[0]?.url.toString()).toBe("https://a.example.com/api/v1/search/items?q=a%20b&tag=x&tag=y");
  });

  it("never passes the caller's credentials or tenant upstream", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { secret: "sk-account" });
    stubUpstream({ a: ok() });

    await ServiceGateway.proxy(
      auth(tenantId),
      "acme",
      "v1/run",
      request("GET", {
        headers: {
          authorization: "Bearer hub_caller_key",
          cookie: "better-auth.session_token=abc",
          "x-tenant-id": "someone-else",
          "x-api-key": "hub_other",
          "x-forwarded-for": "10.1.1.1",
          "x-custom": "kept",
          accept: "application/json",
        },
      }),
    );

    const headers = calls[0]!.headers;
    expect(headers.get("authorization")).toBe("Bearer sk-account");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("x-tenant-id")).toBeNull();
    expect(headers.get("x-api-key")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBeNull();
    expect(headers.get("x-custom")).toBe("kept");
    expect(headers.get("accept")).toBe("application/json");
    expect([...headers.values()].join(" ")).not.toContain("hub_caller_key");
  });

  it("never passes set-cookie back to the caller", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({
      a: ok("{}", {
        headers: { "set-cookie": "upstream=1; Path=/", "content-type": "application/json", "x-request-cost": "2" },
      }),
    });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-request-cost")).toBe("2");
  });

  it("does not follow redirects, and passes a 3xx back unchanged", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }) });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(calls[0]?.redirect).toBe("manual");
    expect(calls).toHaveLength(1);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://169.254.169.254/latest");
  });

  it("gives every upstream call a timeout signal", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.signal?.aborted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// refusals before any upstream call
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: refusals", () => {
  it("answers 404 with a clear message when no account is enabled", async () => {
    const tenantId = newTenantId();
    const disabled = account(tenantId, "off", { service: "firecrawl", config: {} });
    disabled.enabled = false;
    stubUpstream({});

    const preset = await proxyError(ServiceGateway.proxy(auth(tenantId), "firecrawl", "v1/scrape", request("GET")));
    expect(preset.statusCode).toBe(404);
    expect(preset.message).toBe('No enabled account for service "firecrawl"');

    const custom = await proxyError(ServiceGateway.proxy(auth(tenantId), "my-api", "x", request("GET")));
    expect(custom.statusCode).toBe(404);
    expect(custom.message).toBe(
      'No enabled account for service "my-api"; a custom service needs an account with its base URL',
    );
    expect(calls).toHaveLength(0);
  });

  it("does not count quota for a service with no account", async () => {
    let consumed = 0;
    TenantQuota.consumeServiceRequest = async () => {
      consumed += 1;
    };
    await proxyError(ServiceGateway.proxy(auth(newTenantId()), "firecrawl", "x", request("GET")));
    expect(consumed).toBe(0);
  });

  for (const slug of ["Firecrawl", "fire_crawl", "-acme", "", "a".repeat(41), "../etc", "acme/x"]) {
    it(`answers 404 for the invalid slug ${JSON.stringify(slug)} without a lookup`, async () => {
      stubUpstream({});
      const error = await proxyError(ServiceGateway.proxy(auth(newTenantId()), slug, "x", request("GET")));
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe(`Service "${slug}" not found`);
      expect(listCalls).toBe(0);
      expect(calls).toHaveLength(0);
    });
  }

  for (const path of ["../admin", "v1/../../admin", "a/%2e%2e/%2e%2e/admin", "a/..%5Cb", "./x", "%ZZ"]) {
    it(`answers 400 for the path ${JSON.stringify(path)}`, async () => {
      const tenantId = newTenantId();
      account(tenantId, "a");
      stubUpstream({ a: ok() });

      const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", path, request("GET")));

      expect(error.statusCode).toBe(400);
      expect(calls).toHaveLength(0);
    });
  }

  it("skips an account pointing at a private address for a non-default tenant", async () => {
    const tenantId = newTenantId();
    account(tenantId, "internal", { priority: 0, config: { baseUrl: "http://10.0.0.5:8080" } });
    account(tenantId, "public", { priority: 1 });
    stubUpstream({ public: ok() });

    const response = await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(response.headers.get("x-hub-service-account")).toBe("public");
    expect(hostsCalled()).toEqual(["public"]);
    expect(usage[0]?.metadata).toMatchObject({
      attempts: [{ account: "internal", status: null, error: expect.stringContaining("private address") }, { account: "public" }],
    });
  });

  it("refuses a non-default tenant whose only account resolves to a private address", async () => {
    const tenantId = newTenantId();
    account(tenantId, "sneaky", { config: { baseUrl: "https://sneaky.example.com" } });
    useOutboundResolverForTests(async () => [{ address: "169.254.169.254" }]);
    stubUpstream({ sneaky: ok() });

    const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET")));

    expect(error.statusCode).toBe(502);
    expect(error.message).toContain("sneaky: Destination host");
    expect(error.message).toContain("private address");
    expect(calls).toHaveLength(0);
  });

  it("refuses localhost for a non-default tenant", async () => {
    const tenantId = newTenantId();
    account(tenantId, "local", { config: { baseUrl: "http://localhost:9000" } });
    stubUpstream({});

    const error = await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET")));

    expect(error.statusCode).toBe(502);
    expect(error.message).toContain("not allowed");
    expect(calls).toHaveLength(0);
  });

  it("lets the default tenant reach in-cluster addresses", async () => {
    // A slug of its own keeps the default tenant's rotation state apart.
    const service = `cluster-${crypto.randomUUID().slice(0, 8)}`;
    account(DEFAULT_TENANT_ID, "internal", { service, config: { baseUrl: "http://10.0.0.5:8080" } });
    useOutboundResolverForTests(async () => {
      throw new Error("the default tenant must not be checked");
    });
    stubUpstream({ "10.0.0.5": ok("inside") });

    const response = await ServiceGateway.proxy(auth(DEFAULT_TENANT_ID), service, "v1/run", request("GET"));

    expect(await response.text()).toBe("inside");
    expect(calls[0]?.url.toString()).toBe("http://10.0.0.5:8080/v1/run");
  });
});

// ---------------------------------------------------------------------------
// access and quota
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: access", () => {
  it("refuses an API key without the services:invoke scope", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    const error = await proxyError(
      ServiceGateway.proxy(
        auth(tenantId, { method: "api_key", role: "owner", scopes: ["user", "ai:invoke"] }),
        "acme",
        "v1/run",
        request("GET"),
      ),
    );

    expect(error.statusCode).toBe(403);
    expect(error.message).toBe("Missing required scope: services:invoke");
    expect(listCalls).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("allows an API key with services:invoke or *", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    for (const scopes of [["services:invoke"], ["*"]] as AuthScope[][]) {
      const response = await ServiceGateway.proxy(
        auth(tenantId, { method: "api_key", role: "member", scopes }),
        "acme",
        "v1/run",
        request("GET"),
      );
      expect(response.status).toBe(200);
    }
  });

  it("allows a signed-in tenant admin or owner, but not a member", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: ok() });

    for (const role of ["admin", "owner"] as TenantRole[]) {
      const response = await ServiceGateway.proxy(auth(tenantId, { role }), "acme", "v1/run", request("GET"));
      expect(response.status).toBe(200);
    }
    const error = await proxyError(
      ServiceGateway.proxy(auth(tenantId, { role: "member" }), "acme", "v1/run", request("GET")),
    );
    expect(error.statusCode).toBe(403);
    expect(error.message).toBe("Tenant admin role required");
  });

  it("refuses a caller with no tenant", async () => {
    const error = await proxyError(
      ServiceGateway.proxy({ ...auth(newTenantId()), tenant: null }, "acme", "v1/run", request("GET")),
    );
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("No tenant selected");
  });

  it("answers 429 once the tenant's per-minute quota is spent, counting one call per request", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: status(429), b: ok() });
    const caller = auth(tenantId, { settings: { serviceRequestsPerMinute: 1 } });

    // Two upstream attempts, one quota unit.
    const first = await ServiceGateway.proxy(caller, "acme", "v1/run", request("GET"));
    expect(first.headers.get("x-hub-attempts")).toBe("2");

    calls = [];
    const error = await proxyError(ServiceGateway.proxy(caller, "acme", "v1/run", request("GET")));
    expect(error.statusCode).toBe(429);
    expect(error.message).toContain("limit of 1 calls/minute exceeded");
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// usage metering
// ---------------------------------------------------------------------------

describe("ServiceGateway.proxy: usage", () => {
  it("records a successful call with the answering account as the model", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a", { priority: 0 });
    account(tenantId, "b", { priority: 1 });
    stubUpstream({ a: status(429), b: ok() });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("POST", { body: "{}" }), "req-42");

    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      tenantId,
      kind: "service",
      provider: "acme",
      model: "b",
      success: true,
      userId: "user-1",
      requestId: "req-42",
      metadata: {
        method: "POST",
        status: 200,
        attempts: [
          { account: "a", status: 429 },
          { account: "b", status: 200 },
        ],
      },
    });
    expect(typeof usage[0]?.durationMs).toBe("number");
  });

  it("records an upstream error answer as a failure", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: status(404) });

    await ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"));

    expect(usage[0]).toMatchObject({ kind: "service", provider: "acme", model: "a", success: false, requestId: null });
  });

  it("records a failure with no model when no account could answer", async () => {
    const tenantId = newTenantId();
    account(tenantId, "a");
    stubUpstream({ a: new TypeError("down") });

    await proxyError(ServiceGateway.proxy(auth(tenantId), "acme", "v1/run", request("GET"), "req-7"));

    expect(usage).toEqual([
      expect.objectContaining({
        kind: "service",
        provider: "acme",
        model: null,
        success: false,
        requestId: "req-7",
        metadata: { method: "GET", status: 502, attempts: [{ account: "a", status: null, error: "down" }] },
      }),
    ]);
  });

  it("records nothing when the call is refused before any account is tried", async () => {
    stubUpstream({});
    await proxyError(ServiceGateway.proxy(auth(newTenantId()), "acme", "v1/run", request("GET")));
    expect(usage).toHaveLength(0);
  });
});
