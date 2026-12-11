import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { logger } from "../src/libs/logger";
import { useRedisClientForTests } from "../src/libs/redis";
import { AuthRepository, type ScopeFilter } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole, UserRole } from "../src/modules/auth/types";

/**
 * GET and PATCH /api/auth/api-keys through the real app (app.handle, no port).
 * AuthManager.authenticate returns `caller` for any request with an
 * authorization header; the repository is an in-memory table that applies
 * the same tenant filters as the SQL.
 */

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const AUTH = { authorization: "Bearer hub_test_caller" };

interface Owner {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
}

const ALICE: Owner = { id: "user-alice", email: "alice@acme.test", name: "Alice", role: "user" };
const BOB: Owner = { id: "user-bob", email: "bob@acme.test", name: null, role: "user" };
const ROOT: Owner = { id: "user-root", email: "root@hub.test", name: "Root", role: "admin" };

interface Row {
  id: string;
  tenantId: string;
  userId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  updatedAt: Date;
}

type LogInput = Parameters<typeof AuthRepository.recordLog>[0];

let caller: AuthContext;
let table: Row[] = [];
let logs: LogInput[] = [];
let updates: Array<{ id: string; tenantId: string; patch: Record<string, unknown> }> = [];
const owners = new Map([ALICE, BOB, ROOT].map((owner) => [owner.id, owner]));

function as(
  owner: Owner,
  options: { role?: TenantRole; method?: AuthContext["method"]; scopes?: AuthScope[] } = {},
): AuthContext {
  return {
    user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant: { id: TENANT, slug: "acme", name: "Acme", role: options.role ?? "member", settings: {} },
  };
}

function seed(input: Partial<Row> = {}): Row {
  const row: Row = {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    userId: ALICE.id,
    name: "ci",
    keyPrefix: "hub_abcdefgh",
    keyHash: "secret-hash-value",
    scopes: ["emails:send"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...input,
  };
  table.push(row);
  return row;
}

function call(method: string, path: string, json?: unknown, headers: Record<string, string> = AUTH) {
  const init: RequestInit = { method, headers: { ...headers } };
  if (json !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  return app.handle(new Request(`http://localhost/api/auth${path}`, init));
}

const original = {
  authenticate: AuthManager.authenticate,
  findApiKeyById: AuthRepository.findApiKeyById,
  updateApiKey: AuthRepository.updateApiKey,
  listTenantApiKeys: AuthRepository.listTenantApiKeys,
  recordLog: AuthRepository.recordLog,
  recordUsage: AuthRepository.recordUsage,
  recordAuthEvent: AuthRepository.recordAuthEvent,
};
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };

beforeAll(() => {
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
  logger.debug = (() => {}) as typeof logger.debug;
});

afterAll(() => {
  Object.assign(logger, originalLogger);
});

beforeEach(() => {
  caller = as(ALICE);
  table = [];
  logs = [];
  updates = [];
  useRedisClientForTests(null);
  AuthManager.authenticate = async (request: Request) => (request.headers.get("authorization") ? caller : null);
  AuthRepository.recordUsage = async () => {};
  AuthRepository.recordAuthEvent = async () => {};
  AuthRepository.recordLog = async (input) => {
    logs.push(input);
  };
  AuthRepository.findApiKeyById = (async (id: string, tenantId: string) => {
    const row = table.find((entry) => entry.id === id && entry.tenantId === tenantId);
    return row ? { ...row, user: owners.get(row.userId) } : null;
  }) as unknown as typeof AuthRepository.findApiKeyById;
  AuthRepository.updateApiKey = (async (id: string, tenantId: string, patch: Record<string, unknown>) => {
    updates.push({ id, tenantId, patch });
    const row = table.find((entry) => entry.id === id && entry.tenantId === tenantId && !entry.revokedAt);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: new Date() });
    return { ...row };
  }) as unknown as typeof AuthRepository.updateApiKey;
  AuthRepository.listTenantApiKeys = (async (scope: ScopeFilter) =>
    table
      .filter((row) => row.tenantId === scope.tenantId && (!scope.userId || row.userId === scope.userId))
      .map((row) => {
        const owner = owners.get(row.userId)!;
        return {
          id: row.id,
          name: row.name,
          keyPrefix: row.keyPrefix,
          scopes: row.scopes,
          createdAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          ownerId: owner.id,
          ownerEmail: owner.email,
          ownerName: owner.name,
        };
      })) as unknown as typeof AuthRepository.listTenantApiKeys;
});

afterEach(() => {
  Object.assign(AuthManager, { authenticate: original.authenticate });
  Object.assign(AuthRepository, {
    findApiKeyById: original.findApiKeyById,
    updateApiKey: original.updateApiKey,
    listTenantApiKeys: original.listTenantApiKeys,
    recordLog: original.recordLog,
    recordUsage: original.recordUsage,
    recordAuthEvent: original.recordAuthEvent,
  });
  useRedisClientForTests(undefined);
});

describe("GET /api/auth/api-keys", () => {
  it("answers 401 without credentials", async () => {
    const response = await call("GET", "/api-keys", undefined, {});
    expect(response.status).toBe(401);
  });

  it("needs the user scope", async () => {
    caller = as(ALICE, { method: "api_key", scopes: ["emails:send"] });
    const response = await call("GET", "/api-keys");
    expect(response.status).toBe(403);
  });

  it("lists only the caller's keys in the current tenant, with status and owner, and no secrets", async () => {
    const past = new Date(Date.now() - 60_000);
    const used = new Date("2026-02-01T00:00:00Z");
    const mine = seed({ name: "mine", lastUsedAt: used });
    const expired = seed({ name: "old", expiresAt: past });
    const revoked = seed({ name: "gone", revokedAt: past });
    seed({ name: "bob's", userId: BOB.id });
    seed({ name: "elsewhere", tenantId: OTHER_TENANT });

    const response = await call("GET", "/api-keys");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.all).toBe(false);
    expect(body.apiKeys.map((key: { id: string }) => key.id).sort()).toEqual(
      [mine.id, expired.id, revoked.id].sort(),
    );
    const byId = Object.fromEntries(body.apiKeys.map((key: { id: string }) => [key.id, key]));
    expect(byId[mine.id]).toMatchObject({
      name: "mine",
      keyPrefix: "hub_abcdefgh",
      scopes: ["emails:send"],
      status: "active",
      lastUsedAt: used.toISOString(),
      owner: { id: ALICE.id, email: ALICE.email, name: "Alice" },
    });
    expect(byId[expired.id].status).toBe("expired");
    expect(byId[revoked.id].status).toBe("revoked");

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("secret-hash-value");
    expect(raw).not.toContain("keyHash");
    expect(raw).not.toContain("token");
  });

  it("lets tenant admins and owners list every key in the tenant with all=true", async () => {
    seed({ name: "alice" });
    seed({ name: "bob", userId: BOB.id });
    seed({ name: "elsewhere", tenantId: OTHER_TENANT, userId: BOB.id });

    for (const role of ["admin", "owner"] as const) {
      caller = as(ALICE, { role });
      const response = await call("GET", "/api-keys?all=true");
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.all).toBe(true);
      expect(body.apiKeys.map((key: { name: string }) => key.name).sort()).toEqual(["alice", "bob"]);
    }
  });

  it("lets platform admins list every key with all=true", async () => {
    caller = as(ROOT, { role: "member" });
    seed({ name: "bob", userId: BOB.id });
    const response = await call("GET", "/api-keys?all=true");
    expect(response.status).toBe(200);
    expect((await response.json()).apiKeys).toHaveLength(1);
  });

  it("refuses all=true for tenant members", async () => {
    seed({ name: "bob", userId: BOB.id });
    const response = await call("GET", "/api-keys?all=true");
    expect(response.status).toBe(403);
  });

  it("treats all=false as the caller's own keys", async () => {
    caller = as(ALICE, { role: "admin" });
    seed({ name: "alice" });
    seed({ name: "bob", userId: BOB.id });
    const body = await (await call("GET", "/api-keys?all=false")).json();
    expect(body.all).toBe(false);
    expect(body.apiKeys.map((key: { name: string }) => key.name)).toEqual(["alice"]);
  });

  it("refuses callers without a tenant", async () => {
    caller = { ...as(ALICE), tenant: null };
    const response = await call("GET", "/api-keys");
    expect(response.status).toBe(403);
  });

  it("answers 503 when the database is unavailable", async () => {
    AuthRepository.listTenantApiKeys = (async () => null) as unknown as typeof AuthRepository.listTenantApiKeys;
    const response = await call("GET", "/api-keys");
    expect(response.status).toBe(503);
  });
});

describe("PATCH /api/auth/api-keys/:id", () => {
  it("answers 401 without credentials and changes nothing", async () => {
    const key = seed();
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "x" }, {});
    expect(response.status).toBe(401);
    expect(updates).toHaveLength(0);
  });

  it("lets the owner rename, rescope and change expiry, and writes an audit log entry", async () => {
    const key = seed({ name: "ci", scopes: ["emails:send"] });
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    const response = await call("PATCH", `/api-keys/${key.id}`, {
      name: "deploy bot",
      scopes: ["emails:send", "tasks:enqueue"],
      expiresAt,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      id: key.id,
      name: "deploy bot",
      scopes: ["emails:send", "tasks:enqueue"],
      expiresAt,
      status: "active",
      owner: { id: ALICE.id, email: ALICE.email },
    });
    expect(JSON.stringify(body)).not.toContain("secret-hash-value");
    expect(updates).toEqual([
      {
        id: key.id,
        tenantId: TENANT,
        patch: { name: "deploy bot", scopes: ["emails:send", "tasks:enqueue"], expiresAt: new Date(expiresAt) },
      },
    ]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: "info",
      message: "auth.api_key_updated",
      tenantId: TENANT,
      userId: ALICE.id,
      metadata: {
        apiKeyId: key.id,
        keyPrefix: "hub_abcdefgh",
        ownerId: ALICE.id,
        changes: {
          name: { from: "ci", to: "deploy bot" },
          scopes: { from: ["emails:send"], to: ["emails:send", "tasks:enqueue"] },
          expiresAt: { from: null, to: expiresAt },
        },
      },
    });
    expect(JSON.stringify(logs)).not.toContain("secret-hash-value");
  });

  it("clears the expiry with null", async () => {
    const key = seed({ expiresAt: new Date(Date.now() + 3600_000) });
    const response = await call("PATCH", `/api-keys/${key.id}`, { expiresAt: null });
    expect(response.status).toBe(200);
    expect((await response.json()).expiresAt).toBeNull();
    expect(updates[0]?.patch).toEqual({ expiresAt: null });
  });

  it("rejects an expiry in the past", async () => {
    const key = seed();
    const response = await call("PATCH", `/api-keys/${key.id}`, {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(response.status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  it("rejects an empty body, unknown scopes and an empty scope list", async () => {
    const key = seed();
    for (const body of [{}, { scopes: ["root"] }, { scopes: [] }, { name: "" }]) {
      const response = await call("PATCH", `/api-keys/${key.id}`, body);
      expect([400, 422]).toContain(response.status);
    }
    expect(updates).toHaveLength(0);
  });

  it("skips the write and the audit entry when nothing changes", async () => {
    const key = seed({ name: "ci", scopes: ["emails:send", "user"] });
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "ci", scopes: ["user", "emails:send"] });
    expect(response.status).toBe(200);
    expect(updates).toHaveLength(0);
    expect(logs).toHaveLength(0);
  });

  it("hides another member's key from a tenant member (404)", async () => {
    const key = seed({ userId: BOB.id });
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "mine now" });
    expect(response.status).toBe(404);
    expect(updates).toHaveLength(0);
  });

  it("lets a tenant admin edit another member's key", async () => {
    caller = as(ALICE, { role: "admin" });
    const key = seed({ userId: BOB.id });
    const response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["ai:invoke"] });
    expect(response.status).toBe(200);
    expect((await response.json()).owner.id).toBe(BOB.id);
  });

  it("answers 404 for a key in another tenant, even for a tenant owner", async () => {
    caller = as(ALICE, { role: "owner" });
    const key = seed({ tenantId: OTHER_TENANT });
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "x" });
    expect(response.status).toBe(404);
    expect(updates).toHaveLength(0);
  });

  it("answers 404 for a key in another tenant for a platform admin acting on this tenant", async () => {
    caller = as(ROOT);
    const key = seed({ tenantId: OTHER_TENANT, userId: BOB.id });
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "x" });
    expect(response.status).toBe(404);
  });

  it("refuses to edit a revoked key", async () => {
    const key = seed({ revokedAt: new Date() });
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "x" });
    expect(response.status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  it("refuses to grant * to anyone but a platform admin, tenant owners included", async () => {
    const key = seed();
    for (const role of ["member", "admin", "owner"] as const) {
      caller = as(ALICE, { role });
      const response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["*"] });
      expect(response.status).toBe(403);
    }
    expect(updates).toHaveLength(0);
  });

  it("lets a platform admin grant *", async () => {
    caller = as(ROOT);
    const key = seed({ userId: BOB.id });
    const response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["*"] });
    expect(response.status).toBe(200);
    expect((await response.json()).scopes).toEqual(["*"]);
  });

  it("lets a tenant admin keep or remove an existing * but not re-add it", async () => {
    caller = as(ALICE, { role: "admin" });
    const key = seed({ scopes: ["*"] });
    let response = await call("PATCH", `/api-keys/${key.id}`, { name: "renamed", scopes: ["*"] });
    expect(response.status).toBe(200);
    response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["emails:send"] });
    expect(response.status).toBe(200);
    response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["*"] });
    expect(response.status).toBe(403);
  });

  it("does not let an API key caller grant scopes it lacks", async () => {
    caller = as(ALICE, { method: "api_key", scopes: ["user", "emails:send"] });
    const key = seed({ scopes: ["emails:send"] });
    let response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["emails:send", "ai:invoke"] });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
    response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["user", "emails:send"] });
    expect(response.status).toBe(200);
  });

  it("lets an API key caller with * grant any scope but *", async () => {
    caller = as(ALICE, { method: "api_key", scopes: ["*"], role: "admin" });
    const key = seed();
    let response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["workflows:run", "services:invoke"] });
    expect(response.status).toBe(200);
    response = await call("PATCH", `/api-keys/${key.id}`, { scopes: ["*"] });
    expect(response.status).toBe(403);
  });

  it("needs the user scope", async () => {
    caller = as(ALICE, { method: "api_key", scopes: ["emails:send"] });
    const key = seed();
    const response = await call("PATCH", `/api-keys/${key.id}`, { name: "x" });
    expect(response.status).toBe(403);
  });
});

describe("POST /api/auth/api-keys scope limits", () => {
  it("lets an API key create only keys with scopes it holds", async () => {
    const createdWith: AuthScope[][] = [];
    const originalCreate = AuthRepository.createApiKey;
    AuthRepository.createApiKey = (async (input: { scopes: AuthScope[] }) => {
      createdWith.push(input.scopes);
      return { id: "new-key", createdAt: new Date(), expiresAt: null, ...input } as never;
    }) as typeof AuthRepository.createApiKey;
    try {
      caller = as(ALICE, { method: "api_key", scopes: ["user", "emails:send"] });
      const refused = await call("POST", "/api-keys", { name: "wider", scopes: ["emails:send", "ai:invoke"] });
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain("ai:invoke");
      expect(createdWith).toHaveLength(0);

      const allowed = await call("POST", "/api-keys", { name: "same", scopes: ["emails:send"] });
      expect(allowed.status).toBe(200);
      expect(createdWith).toEqual([["emails:send"]]);

      caller = as(ALICE, { method: "session", scopes: ["user"] });
      const fromSession = await call("POST", "/api-keys", { name: "session", scopes: ["ai:invoke"] });
      expect(fromSession.status).toBe(200);
    } finally {
      AuthRepository.createApiKey = originalCreate;
    }
  });
});
