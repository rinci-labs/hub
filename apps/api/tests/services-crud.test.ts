import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { DEFAULT_TENANT_ID } from "../src/db/schema";
import { AppError } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import { useOutboundResolverForTests } from "../src/libs/outbound";
import { useRedisClientForTests } from "../src/libs/redis";
import { SecretBox } from "../src/libs/secrets";
import { AuthRepository } from "../src/modules/auth/repository";
import type { AuthContext, TenantRole, UserRole } from "../src/modules/auth/types";
import { SERVICE_PRESETS } from "../src/modules/services/catalog";
import { ServiceAccountRepository, type DbServiceAccount } from "../src/modules/services/repository";
import { ServiceModel } from "../src/modules/services/schema";
import { serviceAccountSecretAad, ServiceGateway, toAccountResponse } from "../src/modules/services/service";
import { UsageMeter } from "../src/modules/usage/meter";

/**
 * Account management in ServiceGateway, with ServiceAccountRepository
 * replaced by an in-memory table (methods swapped on the exported object, as
 * tests/tenancy.test.ts does with TenantRepository).
 */

const SECRET_KEY = "services-crud-test-secret-key-0123456789ab";
const box = new SecretBox(SECRET_KEY);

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
const original = { ...ServiceAccountRepository };
const originalRecordLog = AuthRepository.recordLog;
const originalUsage = UsageMeter.record;
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error };

type CreateInput = Parameters<typeof ServiceAccountRepository.create>[0];
type UpdatePatch = Parameters<typeof ServiceAccountRepository.update>[2];

let table: DbServiceAccount[] = [];
let created: CreateInput[] = [];
let patches: Array<{ tenantId: string; id: string; patch: UpdatePatch }> = [];
let logs: Array<Parameters<typeof AuthRepository.recordLog>[0]> = [];
let createError: unknown = null;
let updateError: unknown = null;

const TENANT = "11111111-1111-4111-8111-111111111111";

function auth(tenantId = TENANT, role: TenantRole = "admin", userRole: UserRole = "user"): AuthContext {
  return {
    user: { id: "user-1", email: "a@acme.test", role: userRole },
    method: "session",
    provider: "better-auth",
    scopes: ["user"],
    tenant: { id: tenantId, slug: "acme", name: "Acme", role, settings: {} },
  };
}

const createBody = (input: Partial<ServiceModel["createAccountBody"]> = {}) =>
  ServiceModel.createAccountBody.parse({ service: "firecrawl", name: "main", secret: "sk-live-123", ...input });

function seed(input: Partial<DbServiceAccount> = {}): DbServiceAccount {
  const id = input.id ?? crypto.randomUUID();
  const tenantId = input.tenantId ?? TENANT;
  const row: DbServiceAccount = {
    id,
    tenantId,
    service: "acme",
    name: "seeded",
    priority: 3,
    enabled: true,
    config: { baseUrl: "https://seeded.example.com" },
    secretCiphertext: box.encrypt("sk-old", serviceAccountSecretAad(tenantId, id)),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...input,
  };
  table.push(row);
  return row;
}

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected the call to fail");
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
  logger.info = originalLogger.info;
  logger.warn = originalLogger.warn;
  logger.error = originalLogger.error;
});

beforeEach(() => {
  table = [];
  created = [];
  patches = [];
  logs = [];
  createError = null;
  updateError = null;
  useRedisClientForTests(null);
  useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
  AuthRepository.recordLog = async (input) => {
    logs.push(input);
  };
  UsageMeter.record = async () => {};

  ServiceAccountRepository.list = async (tenantId) => table.filter((row) => row.tenantId === tenantId);
  ServiceAccountRepository.listEnabled = async (tenantId, service) =>
    table.filter((row) => row.tenantId === tenantId && row.service === service && row.enabled);
  ServiceAccountRepository.find = async (tenantId, id) =>
    table.find((row) => row.tenantId === tenantId && row.id === id) ?? null;
  ServiceAccountRepository.create = async (input) => {
    created.push(input);
    if (createError) throw createError;
    const now = new Date("2026-02-01T00:00:00Z");
    const row: DbServiceAccount = { ...input, createdAt: now, updatedAt: now };
    table.push(row);
    return row;
  };
  ServiceAccountRepository.update = async (tenantId, id, patch) => {
    patches.push({ tenantId, id, patch });
    if (updateError) throw updateError;
    const row = table.find((entry) => entry.tenantId === tenantId && entry.id === id);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: new Date("2026-03-01T00:00:00Z") });
    return row;
  };
  ServiceAccountRepository.remove = async (tenantId, id) => {
    const before = table.length;
    table = table.filter((row) => !(row.tenantId === tenantId && row.id === id));
    return table.length < before;
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(ServiceAccountRepository, original);
  AuthRepository.recordLog = originalRecordLog;
  UsageMeter.record = originalUsage;
  useRedisClientForTests(undefined);
  useOutboundResolverForTests(null);
});

describe("ServiceGateway.catalog", () => {
  it("lists the built-in presets", () => {
    const catalog = ServiceGateway.catalog();
    expect(catalog.services).toBe(SERVICE_PRESETS);
    expect(ServiceModel.catalogResponse.safeParse(catalog).success).toBe(true);
  });
});

describe("ServiceGateway.listAccounts", () => {
  it("returns only the tenant's accounts, without keys", async () => {
    seed({ name: "mine" });
    seed({ name: "theirs", tenantId: crypto.randomUUID() });

    const accounts = await ServiceGateway.listAccounts(auth(TENANT, "member"));

    expect(accounts.map((entry) => entry.name)).toEqual(["mine"]);
    expect(accounts[0]).not.toHaveProperty("secretCiphertext");
    expect(accounts[0]?.hasSecret).toBe(true);
    expect(JSON.stringify(accounts)).not.toContain("v1.");
    expect(ServiceModel.accountsResponse.safeParse({ accounts }).success).toBe(true);
  });

  it("needs a tenant", async () => {
    const error = await failure(ServiceGateway.listAccounts({ ...auth(), tenant: null }));
    expect(error.statusCode).toBe(403);
  });
});

describe("ServiceGateway.createAccount", () => {
  it("needs a tenant admin", async () => {
    const error = await failure(ServiceGateway.createAccount(auth(TENANT, "member"), createBody()));
    expect(error.statusCode).toBe(403);
    expect(error.message).toBe("Tenant admin role required");
    expect(created).toHaveLength(0);
  });

  it("lets tenant owners and platform admins add accounts", async () => {
    await ServiceGateway.createAccount(auth(TENANT, "owner"), createBody({ name: "one" }));
    await ServiceGateway.createAccount(auth(TENANT, "member", "admin"), createBody({ name: "two" }));
    expect(created.map((entry) => entry.name)).toEqual(["one", "two"]);
  });

  it("answers 400 for a custom service without a base URL", async () => {
    const error = await failure(ServiceGateway.createAccount(auth(), createBody({ service: "acme" })));
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe('"acme" has no preset; set config.baseUrl to the service\'s API address');
    expect(created).toHaveLength(0);
  });

  it("answers 409 for a duplicate name, however deep the unique violation is wrapped", async () => {
    createError = new Error("insert failed", { cause: Object.assign(new Error("duplicate key"), { code: "23505" }) });
    const error = await failure(ServiceGateway.createAccount(auth(), createBody({ name: "dupe" })));
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('An account named "dupe" already exists');
  });

  it("passes other database errors through", async () => {
    createError = Object.assign(new Error("connection lost"), { code: "08006" });
    await expect(ServiceGateway.createAccount(auth(), createBody())).rejects.toThrow("connection lost");
  });

  it("stores the key encrypted for this tenant and account, and never returns it", async () => {
    const account = await ServiceGateway.createAccount(auth(), createBody({ secret: "sk-live-123" }));

    const stored = created[0]!;
    expect(stored.tenantId).toBe(TENANT);
    expect(stored.id).toBe(account.id);
    expect(stored.secretCiphertext.startsWith("v1.")).toBe(true);
    expect(stored.secretCiphertext).not.toContain("sk-live-123");
    expect(box.decrypt(stored.secretCiphertext, serviceAccountSecretAad(TENANT, stored.id))).toBe("sk-live-123");
    expect(serviceAccountSecretAad(TENANT, stored.id)).toBe(`tenant-service-account:${TENANT}:${stored.id}`);
    // Bound to the tenant and the account: moving the ciphertext breaks it.
    expect(() => box.decrypt(stored.secretCiphertext, serviceAccountSecretAad(crypto.randomUUID(), stored.id))).toThrow();
    expect(() => box.decrypt(stored.secretCiphertext, serviceAccountSecretAad(TENANT, crypto.randomUUID()))).toThrow();

    expect(account.hasSecret).toBe(true);
    expect(account).not.toHaveProperty("secret");
    expect(account).not.toHaveProperty("secretCiphertext");
    expect(JSON.stringify(account)).not.toContain("sk-live-123");
    expect(JSON.stringify(logs)).not.toContain("sk-live-123");
  });

  it("returns the resolved base URL and auth type", async () => {
    const preset = await ServiceGateway.createAccount(auth(), createBody({ service: "firecrawl", name: "fc" }));
    expect(preset).toMatchObject({ baseUrl: "https://api.firecrawl.dev", authType: "bearer", config: {} });

    const header = await ServiceGateway.createAccount(auth(), createBody({ service: "exa", name: "exa" }));
    expect(header).toMatchObject({ baseUrl: "https://api.exa.ai", authType: "header" });

    const custom = await ServiceGateway.createAccount(
      auth(),
      createBody({ service: "acme", name: "custom", config: { baseUrl: "https://api.acme.dev/v2", authType: "query" } }),
    );
    expect(custom).toMatchObject({
      service: "acme",
      baseUrl: "https://api.acme.dev/v2",
      authType: "query",
      priority: 0,
      enabled: true,
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    expect(ServiceModel.account.safeParse(custom).success).toBe(true);
  });

  it("refuses a private base URL for a non-default tenant, but not for the default tenant", async () => {
    const config = { baseUrl: "http://10.0.0.5:8080" };
    const error = await failure(ServiceGateway.createAccount(auth(), createBody({ service: "acme", config })));
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("private address");
    expect(created).toHaveLength(0);

    const account = await ServiceGateway.createAccount(
      auth(DEFAULT_TENANT_ID),
      createBody({ service: "acme", config }),
    );
    expect(account.baseUrl).toBe("http://10.0.0.5:8080");
  });

  it("answers 503 when tenant secret storage is not configured", async () => {
    setEnv({ TENANT_SECRET_KEY: undefined });
    try {
      const error = await failure(ServiceGateway.createAccount(auth(), createBody()));
      expect(error.statusCode).toBe(503);
      expect(table).toHaveLength(0);
    } finally {
      setEnv({ TENANT_SECRET_KEY: SECRET_KEY });
    }
  });

  it("writes an audit entry without the key", async () => {
    const account = await ServiceGateway.createAccount(auth(), createBody());
    expect(logs).toEqual([
      expect.objectContaining({
        message: "tenant.service_account_added",
        tenantId: TENANT,
        userId: "user-1",
        metadata: { accountId: account.id, service: "firecrawl" },
      }),
    ]);
  });
});

describe("ServiceGateway.updateAccount", () => {
  it("needs a tenant admin", async () => {
    const row = seed();
    const error = await failure(ServiceGateway.updateAccount(auth(TENANT, "member"), row.id, { priority: 1 }));
    expect(error.statusCode).toBe(403);
    expect(patches).toHaveLength(0);
  });

  it("answers 404 for an account of another tenant or a missing one", async () => {
    const other = seed({ tenantId: crypto.randomUUID() });
    for (const id of [other.id, crypto.randomUUID()]) {
      const error = await failure(ServiceGateway.updateAccount(auth(), id, { priority: 1 }));
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe("Service account not found");
    }
    expect(patches).toHaveLength(0);
  });

  it("answers 404 when the row disappears before the update", async () => {
    const row = seed();
    ServiceAccountRepository.update = async () => null;
    const error = await failure(ServiceGateway.updateAccount(auth(), row.id, { priority: 1 }));
    expect(error.statusCode).toBe(404);
  });

  it("only changes the fields that were sent", async () => {
    const row = seed();
    const before = row.secretCiphertext;

    const updated = await ServiceGateway.updateAccount(auth(), row.id, { priority: 7 });

    expect(patches[0]?.patch).toEqual({ priority: 7 });
    expect(updated).toMatchObject({
      name: "seeded",
      priority: 7,
      enabled: true,
      config: { baseUrl: "https://seeded.example.com" },
      baseUrl: "https://seeded.example.com",
      authType: "bearer",
    });
    expect(row.secretCiphertext).toBe(before);
  });

  it("passes false and 0 through rather than dropping them", async () => {
    const row = seed();
    await ServiceGateway.updateAccount(auth(), row.id, { enabled: false, priority: 0 });
    expect(patches[0]?.patch).toEqual({ enabled: false, priority: 0 });
  });

  it("re-encrypts only when a new key is sent", async () => {
    const row = seed();

    await ServiceGateway.updateAccount(auth(), row.id, { name: "renamed" });
    expect(patches[0]?.patch).not.toHaveProperty("secretCiphertext");

    const updated = await ServiceGateway.updateAccount(auth(), row.id, { secret: "sk-new" });
    const ciphertext = patches[1]?.patch.secretCiphertext;
    expect(ciphertext).toBeString();
    expect(ciphertext).not.toContain("sk-new");
    expect(box.decrypt(ciphertext!, serviceAccountSecretAad(TENANT, row.id))).toBe("sk-new");
    expect(JSON.stringify(updated)).not.toContain("sk-new");
    expect(updated.hasSecret).toBe(true);
  });

  it("audits the changed field names, never the key", async () => {
    const row = seed();
    await ServiceGateway.updateAccount(auth(), row.id, { name: "renamed", secret: "sk-new" });
    expect(logs[0]).toMatchObject({
      message: "tenant.service_account_updated",
      metadata: { accountId: row.id, fields: ["name", "secret"] },
    });
    expect(JSON.stringify(logs)).not.toContain("sk-new");
  });

  it("checks a new config: a custom service still needs a base URL", async () => {
    const row = seed({ service: "acme" });
    const error = await failure(ServiceGateway.updateAccount(auth(), row.id, { config: { authType: "query" } }));
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("config.baseUrl is required for this service");
    expect(patches).toHaveLength(0);
  });

  it("lets a preset service drop its custom base URL", async () => {
    const row = seed({ service: "tavily", config: { baseUrl: "https://proxy.example.com" } });
    const updated = await ServiceGateway.updateAccount(auth(), row.id, { config: {} });
    expect(updated.baseUrl).toBe("https://api.tavily.com");
  });

  it("refuses a private base URL for a non-default tenant", async () => {
    const row = seed();
    const error = await failure(
      ServiceGateway.updateAccount(auth(), row.id, { config: { baseUrl: "http://192.168.1.10" } }),
    );
    expect(error.statusCode).toBe(400);
    expect(patches).toHaveLength(0);
  });

  it("answers 409 when renaming onto an existing name", async () => {
    const row = seed();
    updateError = { code: "23505" };
    const error = await failure(ServiceGateway.updateAccount(auth(), row.id, { name: "taken" }));
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('An account named "taken" already exists');
  });

  it("clears the account's cooldown so it gets a fresh chance", async () => {
    const tenantId = crypto.randomUUID();
    const first = seed({ tenantId, name: "first", priority: 0, config: { baseUrl: "https://first.example.com" } });
    seed({ tenantId, name: "second", priority: 1, config: { baseUrl: "https://second.example.com" } });
    // Fresh ciphertexts for this tenant.
    for (const row of table) row.secretCiphertext = box.encrypt("k", serviceAccountSecretAad(row.tenantId, row.id));
    const hosts: string[] = [];
    let firstAnswers = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const host = new URL(String(input)).hostname.split(".")[0]!;
      hosts.push(host);
      if (host === "first" && firstAnswers++ === 0) return new Response("bad key", { status: 401 });
      return new Response("ok");
    }) as unknown as typeof fetch;
    const proxy = () =>
      ServiceGateway.proxy(auth(tenantId), "acme", "x", new Request("http://hub.test/api/services/acme/x"));

    await proxy(); // first: 401, rests 5 minutes; second answers.
    await proxy(); // first is resting, so second goes first.
    expect(hosts).toEqual(["first", "second", "second"]);

    await ServiceGateway.updateAccount(auth(tenantId), first.id, { secret: "sk-fixed" });
    hosts.length = 0;
    await proxy();
    expect(hosts).toEqual(["first"]);
  });
});

describe("ServiceGateway.removeAccount", () => {
  it("needs a tenant admin", async () => {
    const row = seed();
    const error = await failure(ServiceGateway.removeAccount(auth(TENANT, "member"), row.id));
    expect(error.statusCode).toBe(403);
    expect(table).toHaveLength(1);
  });

  it("answers 404 when the account is missing or belongs to another tenant", async () => {
    const other = seed({ tenantId: crypto.randomUUID() });
    for (const id of [other.id, crypto.randomUUID()]) {
      const error = await failure(ServiceGateway.removeAccount(auth(), id));
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe("Service account not found");
    }
    expect(table).toHaveLength(1);
    expect(logs).toHaveLength(0);
  });

  it("removes the account and audits it", async () => {
    const row = seed();
    await expect(ServiceGateway.removeAccount(auth(), row.id)).resolves.toBeUndefined();
    expect(table).toHaveLength(0);
    expect(logs[0]).toMatchObject({ message: "tenant.service_account_removed", metadata: { accountId: row.id } });
  });
});

describe("toAccountResponse", () => {
  it("reports null baseUrl and the configured auth type when nothing resolves", () => {
    const row = seed({ service: "acme", config: { authType: "basic" } });
    expect(toAccountResponse(row)).toMatchObject({ baseUrl: null, authType: "basic", hasSecret: true });
    expect(toAccountResponse({ ...row, config: {} }).authType).toBe("bearer");
  });

  it("says when no key is stored", () => {
    const row = seed({ secretCiphertext: "" });
    expect(toAccountResponse(row).hasSecret).toBe(false);
  });
});
