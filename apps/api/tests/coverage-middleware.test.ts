import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Elysia } from "elysia";

import { app as realApp } from "../src/app";
import { ErrorResponses } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import { useRedisClientForTests } from "../src/libs/redis";
import { authHub } from "../src/middleware";
import { AuthRepository, type UsageEventInput } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext } from "../src/modules/auth/types";

const originalAuthenticate = AuthManager.authenticate;
const originalRecordUsage = AuthRepository.recordUsage;
const originalWarn = logger.warn;

const auth = (apiKeyId = crypto.randomUUID()): AuthContext => ({
  user: { id: "user-1", email: "a@acme.test", role: "user" },
  method: "api_key",
  provider: "internal",
  apiKeyId,
  scopes: ["user"],
  tenant: { id: `tenant-${crypto.randomUUID()}`, slug: "acme", name: "Acme", role: "member", settings: {} },
});

let currentAuth: AuthContext | null = null;
let recorded: UsageEventInput[] = [];
let recordUsageImpl: (input: UsageEventInput) => Promise<void>;

/** A controller as the app builds them: its own instance that uses authHub. */
function controller(prefix: string) {
  return new Elysia({ prefix })
    .use(authHub)
    .get("/open", () => ({ ok: true }))
    .get("/me", ({ auth }) => ({ user: auth.user.id }), { auth: true })
    .post(
      "/created",
      ({ set }) => {
        set.status = 201;
        return { ok: true };
      },
      { auth: true },
    )
    .get(
      "/missing",
      () => {
        throw ErrorResponses.notFound("Widget");
      },
      { auth: true },
    )
    .get(
      "/boom",
      () => {
        throw new Error("kaput");
      },
      { auth: true },
    );
}

function buildApp() {
  return new Elysia()
    .onRequest(({ request, set }) => {
      set.headers["x-request-id"] = AuthManager.getRequestId(request);
    })
    .use(controller("/a"))
    .use(controller("/b"))
    .get("/root", () => "root");
}

const app = buildApp();
const freshIp = () => `203.0.113.${Math.floor(Math.random() * 250) + 1}-${crypto.randomUUID()}`;
const call = (path: string, init: RequestInit = {}) => app.handle(new Request(`http://hub.test${path}`, init));
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeAll(() => {
  useRedisClientForTests(null);
  logger.warn = (() => {}) as typeof logger.warn;
});

afterAll(() => {
  useRedisClientForTests(undefined);
  AuthManager.authenticate = originalAuthenticate;
  AuthRepository.recordUsage = originalRecordUsage;
  logger.warn = originalWarn;
});

beforeEach(() => {
  currentAuth = auth();
  recorded = [];
  recordUsageImpl = async (input) => {
    recorded.push(input);
  };
  AuthManager.authenticate = async () => currentAuth;
  AuthRepository.recordUsage = (input) => recordUsageImpl(input);
});

afterEach(() => {
  AuthManager.authenticate = originalAuthenticate;
  AuthRepository.recordUsage = originalRecordUsage;
});

describe("authHub hook scope", () => {
  it("runs the per-IP limiter for the routes of every controller that uses it", async () => {
    for (const path of ["/a/open", "/b/open", "/a/me", "/b/me"]) {
      const response = await call(path, { headers: { "x-forwarded-for": freshIp() } });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-ratelimit-limit")).toBe("120");
      expect(response.headers.get("x-ratelimit-remaining")).toBe("119");
    }
  });

  it("records usage for authenticated routes of every controller that uses it", async () => {
    await call("/a/me");
    await call("/b/me");
    await flush();
    expect(recorded.map((entry) => entry.path)).toEqual(["/a/me", "/b/me"]);
  });

  it("does not leak hooks to routes outside the controllers", async () => {
    const response = await call("/root", { headers: { "x-forwarded-for": freshIp() } });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-limit")).toBeNull();
  });

  it("records nothing for routes that do not authenticate", async () => {
    await call("/a/open");
    await flush();
    expect(recorded).toEqual([]);
  });
});

describe("per-IP rate limit", () => {
  it("is skipped when the request carries no client IP", async () => {
    const response = await call("/a/open");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-limit")).toBeNull();
    expect(response.headers.get("x-ratelimit-remaining")).toBeNull();
    expect(response.headers.get("x-ratelimit-reset")).toBeNull();
  });

  it("treats an empty x-forwarded-for as no client IP", async () => {
    const response = await call("/a/open", { headers: { "x-forwarded-for": " " } });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-limit")).toBeNull();
  });

  it("prefers cf-connecting-ip and uses the first x-forwarded-for hop", async () => {
    const ip = freshIp();
    await call("/a/open", { headers: { "cf-connecting-ip": ip, "x-forwarded-for": freshIp() } });
    const second = await call("/a/open", { headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } });
    // Same bucket: the second request is the second hit for `ip`.
    expect(second.headers.get("x-ratelimit-remaining")).toBe("118");
  });

  it("sets x-ratelimit headers with a reset time in epoch seconds", async () => {
    const before = Math.floor(Date.now() / 1000);
    const response = await call("/a/open", { headers: { "x-forwarded-for": freshIp() } });
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    expect(Number.isInteger(reset)).toBe(true);
    expect(reset).toBeGreaterThanOrEqual(before + 59);
    expect(reset).toBeLessThanOrEqual(before + 61);
  });

  it("answers 429 with retry-after and the standard error body once the IP budget is spent", async () => {
    const ip = freshIp();
    const headers = { "x-forwarded-for": ip, "x-request-id": "req-limit-1" };
    for (let i = 0; i < 120; i += 1) {
      expect((await call("/a/open", { headers })).status).toBe(200);
    }
    const limited = await call("/b/open", { headers });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const body = (await limited.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      error: "VALIDATION_ERROR",
      code: "VALIDATION_ERROR",
      message: "Too many requests, slow down",
      path: "/b/open",
      requestId: "req-limit-1",
    });

    // Another IP is unaffected.
    expect((await call("/a/open", { headers: { "x-forwarded-for": freshIp() } })).status).toBe(200);
  });

  it("does not run the handler or record usage for a request it rejects", async () => {
    const ip = freshIp();
    for (let i = 0; i < 120; i += 1) await call("/a/open", { headers: { "x-forwarded-for": ip } });
    let authenticated = 0;
    AuthManager.authenticate = async () => {
      authenticated += 1;
      return currentAuth;
    };
    const limited = await call("/a/me", { headers: { "x-forwarded-for": ip } });
    await flush();
    expect(limited.status).toBe(429);
    expect(recorded).toEqual([]);
    expect(authenticated).toBe(0);
  });
});

describe("usage recording", () => {
  it("does not delay the response while usage is being written", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    recordUsageImpl = async (input) => {
      started += 1;
      await pending;
      recorded.push(input);
    };

    const response = await Promise.race([
      call("/a/me"),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1_000)),
    ]);
    expect(response).not.toBe("timeout");
    expect((response as Response).status).toBe(200);
    expect(started).toBe(1);
    expect(recorded).toEqual([]);

    release();
    await flush();
    expect(recorded).toHaveLength(1);
  });

  it("never fails the request when writing usage fails", async () => {
    const originalError = logger.error;
    logger.error = (() => {}) as typeof logger.error;
    try {
      recordUsageImpl = async () => {
        throw new Error("database down");
      };
      const response = await call("/a/me");
      await flush();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user: "user-1" });
    } finally {
      logger.error = originalError;
    }
  });

  it("records method, path without query, status, duration, ip and user agent", async () => {
    const ip = freshIp();
    const response = await call("/a/created?token=secret", {
      method: "POST",
      headers: { "x-forwarded-for": ip, "user-agent": "coverage-test/1.0" },
    });
    await flush();
    expect(response.status).toBe(201);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      auth: currentAuth!,
      method: "POST",
      path: "/a/created",
      statusCode: 201,
      ip,
      userAgent: "coverage-test/1.0",
      errorCode: null,
    });
    expect(recorded[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records AppError failures with their status and code", async () => {
    await call("/a/missing");
    await flush();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ path: "/a/missing", statusCode: 404, errorCode: "NOT_FOUND" });
  });

  it("records unexpected errors as 500 without an error code", async () => {
    const originalError = logger.error;
    logger.error = (() => {}) as typeof logger.error;
    try {
      await call("/b/boom");
      await flush();
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ path: "/b/boom", statusCode: 500, errorCode: null });
    } finally {
      logger.error = originalError;
    }
  });

  it("records nothing when the caller is not authenticated", async () => {
    currentAuth = null;
    const response = await call("/a/me");
    await flush();
    expect(response.status).toBe(401);
    expect(recorded).toEqual([]);
  });
});

describe("request ids", () => {
  it("uses one id for the response header and the usage record", async () => {
    const response = await call("/a/me");
    await flush();
    const header = response.headers.get("x-request-id");
    expect(header).toBeTruthy();
    expect(recorded[0]!.requestId).toBe(header!);
  });

  it("keeps a safe caller-supplied id and replaces an unsafe one", async () => {
    const safe = await call("/a/me", { headers: { "x-request-id": "client-abc.123" } });
    await flush();
    expect(safe.headers.get("x-request-id")).toBe("client-abc.123");
    expect(recorded[0]!.requestId).toBe("client-abc.123");

    const unsafe = await call("/a/me", { headers: { "x-request-id": "bad id with spaces" } });
    await flush();
    const replaced = unsafe.headers.get("x-request-id")!;
    expect(replaced).not.toBe("bad id with spaces");
    expect(replaced).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(recorded[1]!.requestId).toBe(replaced);
  });

  it("uses the same id in an error body and the usage record", async () => {
    const response = await call("/a/missing");
    await flush();
    const header = response.headers.get("x-request-id");
    expect(recorded[0]!.requestId).toBe(header!);
  });
});

describe("authHub inside the real server", () => {
  const realCall = (path: string, init: RequestInit = {}) => realApp.handle(new Request(`http://hub.test${path}`, init));

  it("records usage for successful authenticated requests", async () => {
    currentAuth = { ...auth(), tenant: null };
    // GET /api/tenants lists the caller's tenants; stub the lookup.
    const { TenantRepository } = await import("../src/modules/tenants/repository");
    const originalList = TenantRepository.listForUser;
    TenantRepository.listForUser = async () => [];
    try {
      const response = await realCall("/api/tenants");
      await flush();
      expect(response.status).toBe(200);
      expect(recorded.map((entry) => [entry.path, entry.statusCode])).toEqual([["/api/tenants", 200]]);
      expect(recorded[0]!.requestId).toBe(response.headers.get("x-request-id")!);
    } finally {
      TenantRepository.listForUser = originalList;
    }
  });

  // Regression test (fixed): src/core/server.ts registers a global onError (before `.use(routes)`) that
  // returns the error response, so Elysia never calls authHub's scoped onError
  // (src/middleware/index.ts). Authenticated requests that end in an error (403,
  // 404, 500, ...) are therefore never written to api_usage_events. The same hook
  // records them when no global handler answers first (see "records AppError
  // failures with their status and code" above).
  it("records usage for requests that fail with an AppError", async () => {
    const originalInfo = logger.info;
    logger.info = (() => {}) as typeof logger.info;
    try {
      currentAuth = { ...auth(), tenant: null };
      // requireTenant throws a 403 AppError.
      const response = await realCall("/api/usage");
      await flush();
      expect(response.status).toBe(403);
      expect(recorded.map((entry) => [entry.path, entry.statusCode, entry.errorCode])).toEqual([
        ["/api/usage", 403, "FORBIDDEN"],
      ]);
    } finally {
      logger.info = originalInfo;
    }
  });
});
