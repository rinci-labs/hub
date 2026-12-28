/**
 * The sign-in settings service and its routes on the real app, driven
 * in-process with app.handle(): GET /api/auth/config (public) and
 * GET/PUT /api/settings/auth (platform admins). AuthManager.authenticate is
 * replaced so a request with an authorization header acts as `caller`; the
 * database is a fake postgres-js client (see coverage-db-backed.test.ts).
 */
import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { drizzle } from "drizzle-orm/postgres-js";

import * as realDbClient from "../src/db/client";
import * as dbSchema from "../src/db/schema";

type Database = NonNullable<ReturnType<typeof realDbClient.getDatabase>>;
type Captured = { query: string; params: unknown[] };

const realClient = { ...realDbClient };
let fakeDb: Database | null | undefined;
mock.module("../src/db/client", () => ({
  ...realClient,
  getDatabase: () => (fakeDb === undefined ? realClient.getDatabase() : fakeDb),
}));

const { app } = await import("../src/app");
const { resetEnvForTests } = await import("../src/config/env");
const { logger } = await import("../src/libs/logger");
const { useRedisClientForTests } = await import("../src/libs/redis");
const { getAuth, useAuthForTests } = await import("../src/libs/auth");
const { AppError } = await import("../src/libs/errors");
const { AuthRepository } = await import("../src/modules/auth/repository");
const { AuthManager } = await import("../src/modules/auth/service");
const { defaultAuthSettings } = await import("../src/modules/settings/auth-settings");
const { AuthSettingsService, assertNewAccountEmailAllowed, resetSetupStateForTests } = await import(
  "../src/modules/settings/service"
);
const { TenantRepository } = await import("../src/modules/tenants/repository");
const { TenantService } = await import("../src/modules/tenants/service");
const { AuthSettingsStore } = await import("../src/modules/settings/store");

type AuthContext = NonNullable<Awaited<ReturnType<typeof AuthManager.authenticate>>>;
type AuthSettings = ReturnType<typeof defaultAuthSettings>;

let captured: Captured[] = [];
let humanUsers = 0;
let failWrites = false;
/** The stored platform_settings "auth" row; insert writes it, select reads it. */
let storedRow: Record<string, unknown> | null = null;

function installFakeDb() {
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe(query: string, params: unknown[] = []) {
      captured.push({ query, params });
      let rows: unknown[][] = [];
      if (query.includes('from "users"') && query.includes("count(")) rows = [[humanUsers]];
      if (failWrites && query.includes('insert into "platform_settings"')) {
        const failed = Promise.reject(new Error("write failed"));
        return Object.assign(failed, { values: () => failed });
      }
      if (query.includes('insert into "platform_settings"')) storedRow = JSON.parse(String(params[1]));
      if (query.includes('from "platform_settings"') && storedRow) rows = [["auth", storedRow, "2026-12-01T10:00:00.000Z", null]];
      return Object.assign(Promise.resolve(rows), { values: () => Promise.resolve(rows) });
    },
  };
  fakeDb = drizzle({ client: client as never, schema: dbSchema }) as unknown as Database;
}

const ENV_KEYS = [
  "APP_NAME",
  "AUTH_EMAIL_PASSWORD",
  "AUTH_DISABLE_SIGNUP",
  "AUTH_REQUIRE_EMAIL_VERIFICATION",
  "AUTH_ALLOWED_EMAIL_DOMAINS",
  "AUTH_BLOCK_LEAKED_PASSWORDS",
  "AUTH_ALLOW_TWO_FACTOR",
  "AUTH_KEY_SIGN_IN",
  "AUTH_FIRST_USER_ADMIN",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
] as const;
const savedEnv = new Map<string, string | undefined>();
function useEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}) {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
  // The store reads the env defaults lazily and caches them.
  AuthSettingsStore.setForTests(null);
}
function restoreEnv() {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetEnvForTests();
}

const SECRETS = {
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret-value",
  GITHUB_CLIENT_ID: "github-id",
  GITHUB_CLIENT_SECRET: "github-secret-value",
  TURNSTILE_SITE_KEY: "turnstile-site-key",
  TURNSTILE_SECRET_KEY: "turnstile-secret-value",
};

const originalAuthenticate = AuthManager.authenticate;
const originalRecordUsage = AuthRepository.recordUsage;
const originalRecordLog = AuthRepository.recordLog;
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };

let caller: AuthContext;
let auditLogs: Array<Parameters<typeof AuthRepository.recordLog>[0]> = [];
let infoLogs: unknown[][] = [];

function as(role: "admin" | "manager" | "user", tenantRole: "owner" | "admin" | "member" = "member"): AuthContext {
  return {
    user: { id: "11111111-1111-4111-8111-111111111111", email: "a@acme.test", role },
    method: "session",
    provider: "better-auth",
    scopes: ["user"],
    tenant: { id: "tenant-1", slug: "acme", name: "Acme", role: tenantRole, settings: {} },
  } as AuthContext;
}

const AUTH = { authorization: "Bearer hub_test_caller" };

function call(method: string, path: string, init: { auth?: boolean; json?: unknown; body?: string } = {}) {
  const headers: Record<string, string> = init.auth === false ? {} : { ...AUTH };
  let body: string | undefined = init.body;
  if (init.json !== undefined) body = JSON.stringify(init.json);
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.handle(new Request(`http://localhost/api${path}`, { method, headers, body }));
}

const settingsWrites = () => captured.filter((entry) => entry.query.includes('insert into "platform_settings"'));

beforeAll(() => {
  logger.info = ((...args: unknown[]) => {
    infoLogs.push(args);
  }) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
  logger.debug = (() => {}) as typeof logger.debug;
});

beforeEach(() => {
  captured = [];
  humanUsers = 1;
  failWrites = false;
  storedRow = null;
  auditLogs = [];
  infoLogs = [];
  installFakeDb();
  useEnv();
  resetSetupStateForTests();
  caller = as("admin");
  useRedisClientForTests(null);
  AuthManager.authenticate = async (request: Request) => (request.headers.get("authorization") ? caller : null);
  AuthRepository.recordUsage = async () => {};
  AuthRepository.recordLog = async (entry) => {
    auditLogs.push(entry);
  };
});

afterEach(() => {
  fakeDb = undefined;
  AuthManager.authenticate = originalAuthenticate;
  AuthRepository.recordUsage = originalRecordUsage;
  AuthRepository.recordLog = originalRecordLog;
  useRedisClientForTests(undefined);
  AuthSettingsStore.setForTests(null);
  resetSetupStateForTests();
  useAuthForTests(undefined);
  restoreEnv();
});

afterAll(() => {
  fakeDb = undefined;
  AuthSettingsStore.setForTests(null);
  resetSetupStateForTests();
  useAuthForTests(undefined);
  restoreEnv();
  Object.assign(logger, originalLogger);
});

// ---------------------------------------------------------------- service

describe("AuthSettingsService.publicConfig", () => {
  it("reports the effective settings once accounts exist", async () => {
    useEnv({ APP_NAME: "Acme Hub", AUTH_DISABLE_SIGNUP: "true", AUTH_ALLOWED_EMAIL_DOMAINS: "acme.com" });
    humanUsers = 3;
    expect(await AuthSettingsService.publicConfig()).toEqual({
      appName: "Acme Hub",
      methods: { emailPassword: true, google: false, github: false },
      signUp: false,
      needsSetup: false,
      firstUserBecomesAdmin: false,
      requireEmailVerification: true,
      allowedEmailDomains: ["acme.com"],
      twoFactor: true,
      keySignIn: false,
      turnstileSiteKey: null,
    });
  });

  it("reports keySignIn from AUTH_KEY_SIGN_IN and from a stored override", async () => {
    humanUsers = 2;
    useEnv({ AUTH_KEY_SIGN_IN: "false" });
    expect((await AuthSettingsService.publicConfig()).keySignIn).toBe(false);
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), keySignIn: true });
    expect((await AuthSettingsService.publicConfig()).keySignIn).toBe(true);
  });

  it("with no accounts yet, needs setup and forces email + password and sign-up on", async () => {
    useEnv({ AUTH_EMAIL_PASSWORD: "false", AUTH_DISABLE_SIGNUP: "true" });
    humanUsers = 0;
    const config = await AuthSettingsService.publicConfig();
    expect(config.needsSetup).toBe(true);
    expect(config.methods.emailPassword).toBe(true);
    expect(config.signUp).toBe(true);
    expect(config.firstUserBecomesAdmin).toBe(true);
  });

  it("says the first user will not become admin with AUTH_FIRST_USER_ADMIN off", async () => {
    useEnv({ AUTH_FIRST_USER_ADMIN: "false" });
    humanUsers = 0;
    expect(await AuthSettingsService.publicConfig()).toMatchObject({ needsSetup: true, firstUserBecomesAdmin: false });
  });

  it("stops counting users once an account exists", async () => {
    humanUsers = 0;
    expect((await AuthSettingsService.publicConfig()).needsSetup).toBe(true);
    humanUsers = 1;
    expect((await AuthSettingsService.publicConfig()).needsSetup).toBe(false);
    const counts = () => captured.filter((entry) => entry.query.includes("count(")).length;
    const before = counts();
    humanUsers = 0; // even if the count went back down, setup is over
    expect((await AuthSettingsService.publicConfig()).needsSetup).toBe(false);
    expect((await AuthSettingsService.publicConfig()).needsSetup).toBe(false);
    expect(counts()).toBe(before);
  });

  it("keeps counting while the install has no account", async () => {
    humanUsers = 0;
    await AuthSettingsService.publicConfig();
    await AuthSettingsService.publicConfig();
    expect(captured.filter((entry) => entry.query.includes("count(")).length).toBe(2);
  });

  it("returns the Turnstile site key only when Turnstile is effective, and never a secret", async () => {
    useEnv(SECRETS);
    let config = await AuthSettingsService.publicConfig();
    expect(config.turnstileSiteKey).toBe("turnstile-site-key");
    expect(config.methods).toEqual({ emailPassword: true, google: true, github: true });
    expect(JSON.stringify(config)).not.toMatch(/secret-value/);

    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: false });
    config = await AuthSettingsService.publicConfig();
    expect(config.turnstileSiteKey).toBeNull();

    useEnv({ TURNSTILE_SITE_KEY: "turnstile-site-key" }); // no secret key: not effective
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: true });
    expect((await AuthSettingsService.publicConfig()).turnstileSiteKey).toBeNull();
  });

  it("hides social providers that are on but not configured", async () => {
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), google: true, github: true });
    expect((await AuthSettingsService.publicConfig()).methods).toEqual({ emailPassword: true, google: false, github: false });
  });

  // A fresh install with email + password turned off can still create its first admin.
  it("lets the first account sign up with email and password when the config says it can", async () => {
    useEnv({ AUTH_EMAIL_PASSWORD: "false" });
    humanUsers = 0;
    expect((await AuthSettingsService.publicConfig()).methods.emailPassword).toBe(true);
    expect(getAuth().options.emailAndPassword?.enabled).toBe(true);
    const response = await app.handle(
      new Request("http://localhost/api/identity/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify({ email: "first@acme.test", password: "a-long-password-1", name: "First" }),
      }),
    );
    expect(await response.text()).not.toContain("EMAIL_PASSWORD_SIGN_UP_DISABLED");
  });
});

describe("AuthSettingsService.get and update", () => {
  it("require a platform admin", async () => {
    for (const role of ["user"] as const) {
      for (const tenantRole of ["owner", "admin", "member"] as const) {
        const auth = as(role, tenantRole);
        expect(() => AuthSettingsService.get(auth)).toThrow("Platform admin access required");
        const error = await AuthSettingsService.update(auth, { signUp: false }).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AppError);
        expect((error as InstanceType<typeof AppError>).statusCode).toBe(403);
      }
    }
    expect(settingsWrites()).toEqual([]);
    expect(auditLogs).toEqual([]);
    expect(AuthSettingsService.get(as("manager")).settings).toEqual(defaultAuthSettings());
  });

  it("update merges the patch into the stored overrides and saves only overrides", async () => {
    storedRow = { twoFactor: false };
    const view = await AuthSettingsService.update(as("admin"), { signUp: false, allowedEmailDomains: ["acme.com"] });
    const expected: AuthSettings = { ...defaultAuthSettings(), twoFactor: false, signUp: false, allowedEmailDomains: ["acme.com"] };
    expect(view.settings).toEqual(expected);
    expect(AuthSettingsStore.current()).toEqual(expected);
    const [write] = settingsWrites();
    expect(write!.params).toContain("11111111-1111-4111-8111-111111111111");
    const stored = write!.params.find((param) => typeof param === "string" && param.startsWith("{"));
    expect(JSON.parse(String(stored))).toEqual({ twoFactor: false, signUp: false, allowedEmailDomains: ["acme.com"] });
  });

  it("update lets a later patch replace an earlier override of the same field", async () => {
    await AuthSettingsService.update(as("admin"), { signUp: false });
    await AuthSettingsService.update(as("admin"), { signUp: true, twoFactor: false });
    expect(storedRow).toEqual({ signUp: true, twoFactor: false });
  });

  it("fields an admin never changed keep following the env defaults after an update", async () => {
    await AuthSettingsService.update(as("admin"), { signUp: false });
    expect(storedRow).toEqual({ signUp: false });
    useEnv({ AUTH_REQUIRE_EMAIL_VERIFICATION: "false" });
    await AuthSettingsStore.load();
    expect(AuthSettingsService.get(as("admin")).settings).toMatchObject({ signUp: false, requireEmailVerification: false });
  });

  it("update validates the stored overrides together with the patch", async () => {
    useEnv({ GITHUB_CLIENT_ID: "github-id", GITHUB_CLIENT_SECRET: "github-secret-value" });
    storedRow = { emailPassword: false };
    const error = await AuthSettingsService.update(as("admin"), { github: false }).catch((caught: unknown) => caught);
    expect((error as InstanceType<typeof AppError>).statusCode).toBe(400);
    expect(settingsWrites()).toEqual([]);
    expect(storedRow).toEqual({ emailPassword: false });
  });

  it("update refuses settings that leave no way to sign in, and keeps the old ones", async () => {
    const error = await AuthSettingsService.update(as("admin"), { emailPassword: false }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect((error as InstanceType<typeof AppError>).statusCode).toBe(400);
    expect((error as Error).message).toMatch(/at least one sign-in method/);
    expect(AuthSettingsStore.current().emailPassword).toBe(true);
    expect(settingsWrites()).toEqual([]);
    expect(auditLogs).toEqual([]);
  });

  it("update allows turning email + password off when a social provider is configured", async () => {
    useEnv({ GITHUB_CLIENT_ID: "github-id", GITHUB_CLIENT_SECRET: "github-secret-value" });
    const view = await AuthSettingsService.update(as("admin"), { emailPassword: false, google: false });
    expect(view.effective).toMatchObject({ emailPassword: false, google: false, github: true });
  });

  it("update writes an audit log with the fields, the auth method and the patch, and no env secrets", async () => {
    useEnv(SECRETS);
    await AuthSettingsService.update(as("admin"), { allowedEmailDomains: ["acme.com"], turnstile: false });
    expect(auditLogs).toEqual([
      {
        level: "info",
        message: "platform.auth_settings_updated",
        userId: "11111111-1111-4111-8111-111111111111",
        metadata: {
          fields: ["allowedEmailDomains", "turnstile"],
          method: "session",
          changes: { allowedEmailDomains: ["acme.com"], turnstile: false },
        },
      },
    ]);
    const logged = JSON.stringify(infoLogs);
    expect(logged).toContain("auth_settings_updated");
    // The process log carries field names only.
    expect(logged).not.toContain("acme.com");
    for (const text of [JSON.stringify(auditLogs), logged]) {
      expect(text).not.toMatch(/secret-value/);
      expect(text).not.toContain("turnstile-site-key");
    }
  });

  it("get and update refuse API keys, even a platform admin's, and accept the service key", async () => {
    const apiKey = { ...as("admin"), method: "api_key" } as AuthContext;
    expect(() => AuthSettingsService.get(apiKey)).toThrow("Sign-in settings need a signed-in admin, not an API key");
    const error = await AuthSettingsService.update(apiKey, { signUp: false }).catch((caught: unknown) => caught);
    expect((error as InstanceType<typeof AppError>).statusCode).toBe(403);
    expect(settingsWrites()).toEqual([]);

    const serviceKey = { ...as("admin"), method: "service_key" } as AuthContext;
    expect(AuthSettingsService.get(serviceKey).settings).toEqual(defaultAuthSettings());
    await AuthSettingsService.update(serviceKey, { signUp: false });
    expect(auditLogs[0]!.metadata).toMatchObject({ method: "service_key" });
  });

  it("update still succeeds when the audit log cannot be written", async () => {
    AuthRepository.recordLog = async () => {
      throw new Error("app_logs down");
    };
    await expect(AuthSettingsService.update(as("admin"), { signUp: false })).resolves.toMatchObject({
      settings: { signUp: false },
    });
  });

  it("update fails and changes nothing when the settings cannot be saved", async () => {
    failWrites = true;
    await expect(AuthSettingsService.update(as("admin"), { signUp: false })).rejects.toThrow();
    expect(AuthSettingsStore.current().signUp).toBe(true);
    expect(auditLogs).toEqual([]);
  });
});

// ---------------------------------------------------------------- routes

describe("GET /api/auth/config", () => {
  it("is public and returns the documented shape", async () => {
    useEnv({ APP_NAME: "Acme Hub", ...SECRETS });
    humanUsers = 2;
    const response = await call("GET", "/auth/config", { auth: false });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        "allowedEmailDomains",
        "appName",
        "firstUserBecomesAdmin",
        "methods",
        "needsSetup",
        "requireEmailVerification",
        "signUp",
        "keySignIn",
        "turnstileSiteKey",
        "twoFactor",
      ].sort(),
    );
    expect(body).toEqual({
      appName: "Acme Hub",
      methods: { emailPassword: true, google: true, github: true },
      signUp: true,
      needsSetup: false,
      firstUserBecomesAdmin: false,
      requireEmailVerification: true,
      allowedEmailDomains: [],
      twoFactor: true,
      keySignIn: false,
      turnstileSiteKey: "turnstile-site-key",
    });
    expect(JSON.stringify(body)).not.toMatch(/secret-value/);
  });

  it("does not call the authenticator", async () => {
    let called = 0;
    AuthManager.authenticate = async () => {
      called += 1;
      return null;
    };
    expect((await call("GET", "/auth/config", { auth: false })).status).toBe(200);
    expect(called).toBe(0);
  });

  it("reports a fresh install", async () => {
    humanUsers = 0;
    const body = (await (await call("GET", "/auth/config", { auth: false })).json()) as { needsSetup: boolean };
    expect(body.needsSetup).toBe(true);
  });
});

describe("assertNewAccountEmailAllowed", () => {
  it("reserves the system address and applies the domain allowlist", () => {
    expect(() => assertNewAccountEmailAllowed("Service@Rinci.local")).toThrow("This email address is reserved");
    expect(() => assertNewAccountEmailAllowed("a@anywhere.test")).not.toThrow();
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), allowedEmailDomains: ["acme.com"] });
    expect(() => assertNewAccountEmailAllowed("a@mail.acme.com")).not.toThrow();
    let error: unknown;
    try {
      assertNewAccountEmailAllowed("a@evil.test");
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as InstanceType<typeof AppError>).statusCode).toBe(403);
    expect((error as Error).message).toBe("Accounts for this email domain are not allowed here");
  });

  it("ignores closed sign-up: an admin adding someone is an invitation", () => {
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), signUp: false });
    expect(() => assertNewAccountEmailAllowed("new@anywhere.test")).not.toThrow();
  });
});

describe("hub endpoints that create accounts", () => {
  const originalFindUser = TenantRepository.findUserByEmail;
  const originalUpsertUser = AuthRepository.upsertUser;
  let upserts: string[] = [];
  let existing: Awaited<ReturnType<typeof TenantRepository.findUserByEmail>> = null;

  beforeEach(() => {
    upserts = [];
    existing = null;
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), allowedEmailDomains: ["acme.com"] });
    TenantRepository.findUserByEmail = async () => existing;
    // Returning null stops the flow right after the check with a 503.
    AuthRepository.upsertUser = (async (input: { email: string }) => {
      upserts.push(input.email);
      return null;
    }) as typeof AuthRepository.upsertUser;
  });
  afterEach(() => {
    TenantRepository.findUserByEmail = originalFindUser;
    AuthRepository.upsertUser = originalUpsertUser;
  });

  const tenantAdmin = () => as("user", "admin");
  const statusOf = (promise: Promise<unknown>) =>
    promise.then(
      () => 200,
      (error: unknown) => (error instanceof AppError ? error.statusCode : 500),
    );

  it("TenantService.addMember refuses a new address outside the allowed domains", async () => {
    expect(await statusOf(TenantService.addMember(tenantAdmin(), { email: "a@evil.test", role: "member" } as never))).toBe(403);
    expect(upserts).toEqual([]);
    expect(await statusOf(TenantService.addMember(tenantAdmin(), { email: "service@rinci.local", role: "member" } as never))).toBe(403);
    expect(await statusOf(TenantService.addMember(tenantAdmin(), { email: "a@acme.com", role: "member" } as never))).toBe(503);
    expect(upserts).toEqual(["a@acme.com"]);
  });

  it("TenantService.addMember still adds people who already have an account", async () => {
    existing = { id: "user-2", email: "old@evil.test", role: "user" } as never;
    expect(await statusOf(TenantService.addMember(tenantAdmin(), { email: "old@evil.test", role: "member" } as never))).toBe(503);
    expect(upserts).toEqual(["old@evil.test"]);
  });

  it("AuthManager.register refuses a new address outside the allowed domains", async () => {
    expect(await statusOf(AuthManager.register(tenantAdmin(), { email: "a@evil.test", name: "A" } as never))).toBe(403);
    expect(upserts).toEqual([]);
    expect(await statusOf(AuthManager.register(tenantAdmin(), { email: "a@acme.com", name: "A" } as never))).toBe(503);
    expect(upserts).toEqual(["a@acme.com"]);
  });

  it("AuthManager.register does not apply the check to an existing user", async () => {
    existing = { id: "user-2", email: "old@evil.test", role: "user" } as never;
    // A platform admin may issue a key for an existing non-admin user.
    expect(await statusOf(AuthManager.register(as("admin", "admin"), { email: "old@evil.test", name: "O" } as never))).toBe(503);
    expect(upserts).toEqual(["old@evil.test"]);
  });
});

describe("GET /api/settings/auth", () => {
  it("answers 401 without credentials", async () => {
    expect((await call("GET", "/settings/auth", { auth: false })).status).toBe(401);
  });

  it("answers 403 for a platform admin's API key", async () => {
    caller = { ...as("admin"), method: "api_key" } as AuthContext;
    expect((await call("GET", "/settings/auth")).status).toBe(403);
    expect((await call("PUT", "/settings/auth", { json: { signUp: false } })).status).toBe(403);
    expect(settingsWrites()).toEqual([]);
  });

  it("answers 403 for users who are not platform admins, tenant owners included", async () => {
    for (const tenantRole of ["owner", "admin", "member"] as const) {
      caller = as("user", tenantRole);
      expect((await call("GET", "/settings/auth")).status).toBe(403);
    }
  });

  it("returns settings, effective settings, integrations and defaults to a platform admin", async () => {
    useEnv({ GOOGLE_CLIENT_ID: "google-id", GOOGLE_CLIENT_SECRET: "google-secret-value", TURNSTILE_SECRET_KEY: "turnstile-secret-value" });
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), signUp: false, turnstile: true });
    const response = await call("GET", "/settings/auth");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, Record<string, unknown>>;
    expect(body.settings).toEqual({ ...defaultAuthSettings(), signUp: false, turnstile: true });
    expect(body.effective).toEqual({ ...defaultAuthSettings(), signUp: false, google: true, github: false, turnstile: false });
    expect(body.integrations).toEqual({ google: true, github: false, turnstile: false });
    expect(body.defaults).toEqual(defaultAuthSettings());
    expect(JSON.stringify(body)).not.toMatch(/secret-value/);
  });
});

describe("PUT /api/settings/auth", () => {
  it("answers 401 without credentials and 403 for non-admins, saving nothing", async () => {
    expect((await call("PUT", "/settings/auth", { auth: false, json: { signUp: false } })).status).toBe(401);
    caller = as("user", "owner");
    expect((await call("PUT", "/settings/auth", { json: { signUp: false } })).status).toBe(403);
    expect(settingsWrites()).toEqual([]);
    expect(AuthSettingsStore.current().signUp).toBe(true);
  });

  it("saves the changed fields for a platform admin and applies them at once", async () => {
    const response = await call("PUT", "/settings/auth", {
      json: { signUp: false, allowedEmailDomains: [" ACME.com "], requireEmailVerification: false },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { settings: AuthSettings };
    expect(body.settings).toMatchObject({ signUp: false, allowedEmailDomains: ["acme.com"], requireEmailVerification: false });
    expect(settingsWrites()).toHaveLength(1);
    expect(AuthSettingsStore.current()).toEqual(body.settings);
    // Stored as asked, but closed sign-up and a domain allowlist force verification on.
    expect((body as unknown as { effective: AuthSettings }).effective.requireEmailVerification).toBe(true);
    expect(getAuth().options.emailAndPassword?.requireEmailVerification).toBe(true);

    const config = (await (await call("GET", "/auth/config", { auth: false })).json()) as { signUp: boolean };
    expect(config.signUp).toBe(false);

    const reopened = await call("PUT", "/settings/auth", { json: { signUp: true, allowedEmailDomains: [] } });
    expect(reopened.status).toBe(200);
    expect(getAuth().options.emailAndPassword?.requireEmailVerification).toBe(false);
  });

  it("lets a platform admin hide the key sign-in, and the public config follows", async () => {
    humanUsers = 2;
    const response = await call("PUT", "/settings/auth", { json: { keySignIn: false } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { settings: AuthSettings };
    expect(body.settings.keySignIn).toBe(false);
    const config = (await (await call("GET", "/auth/config", { auth: false })).json()) as { keySignIn: boolean };
    expect(config.keySignIn).toBe(false);
  });

  it("answers 400 for unknown fields, bad domains and wrong types", async () => {
    for (const json of [
      { signup: false },
      { allowedEmailDomains: ["not a domain"] },
      { allowedEmailDomains: ["localhost"] },
      { allowedEmailDomains: "acme.com" },
      { allowedEmailDomains: Array.from({ length: 51 }, (_, i) => `d${i}.test`) },
      { twoFactor: "yes" },
      { emailPassword: null },
    ]) {
      const response = await call("PUT", "/settings/auth", { json });
      expect(response.status).toBe(400);
    }
    expect(settingsWrites()).toEqual([]);
  });

  // A body that is not valid JSON is a client error (400), not a server error.
  it("answers 400 for a body that is not JSON", async () => {
    expect((await call("PUT", "/settings/auth", { body: "{not json" })).status).toBe(400);
    expect(settingsWrites()).toEqual([]);
  });

  it("answers 400 when no sign-in method would remain", async () => {
    const response = await call("PUT", "/settings/auth", { json: { emailPassword: false } });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toMatch(/at least one sign-in method/);
    expect(settingsWrites()).toEqual([]);
  });

  it("goes by platform role, not tenant role", async () => {
    caller = as("user", "owner");
    expect((await call("PUT", "/settings/auth", { json: {} })).status).toBe(403);
    caller = as("manager");
    expect((await call("PUT", "/settings/auth", { json: {} })).status).toBe(200);
  });
});
