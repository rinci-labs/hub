/**
 * Sign-in settings code that talks to Postgres, against drizzle with a fake
 * postgres-js client (the pattern of coverage-db-backed.test.ts): the
 * platform_settings repository and store, the account-creation rules, the
 * first-user promotion and the Better Auth instance built from the settings.
 */
import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { drizzle } from "drizzle-orm/postgres-js";

import * as realDbClient from "../src/db/client";
import * as dbSchema from "../src/db/schema";

type Database = NonNullable<ReturnType<typeof realDbClient.getDatabase>>;
type Captured = { query: string; params: unknown[] };

// Delegate to the real module unless a test installs a fake database, so
// other test files in the same process see the usual behaviour.
const realClient = { ...realDbClient };
let fakeDb: Database | null | undefined;
mock.module("../src/db/client", () => ({
  ...realClient,
  getDatabase: () => (fakeDb === undefined ? realClient.getDatabase() : fakeDb),
}));

const { resetEnvForTests } = await import("../src/config/env");
const { logger } = await import("../src/libs/logger");
const { useRedisClientForTests } = await import("../src/libs/redis");
const { APIError } = await import("better-auth/api");

const { assertAccountMayBeCreated, countHumanUsers, getAuth, promoteFirstUser, useAuthForTests } = await import("../src/libs/auth");
const { PlatformSettingsRepository } = await import("../src/modules/settings/repository");
const { AuthSettingsStore } = await import("../src/modules/settings/store");
const { EmailService } = await import("../src/modules/email/service");
const { defaultAuthSettings, effectiveAuthSettings } = await import("../src/modules/settings/auth-settings");

type AuthSettings = ReturnType<typeof defaultAuthSettings>;

let captured: Captured[] = [];
let respond: (query: string, params: unknown[]) => unknown[][] = () => [];

function installFakeDb() {
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe(query: string, params: unknown[] = []) {
      captured.push({ query, params });
      let rows: unknown[][];
      try {
        rows = respond(query, params);
      } catch (error) {
        const failed = Promise.reject(error);
        return Object.assign(failed, { values: () => failed });
      }
      return Object.assign(Promise.resolve(rows), { values: () => Promise.resolve(rows) });
    },
  };
  fakeDb = drizzle({ client: client as never, schema: dbSchema }) as unknown as Database;
}

const ENV_KEYS = [
  "AUTH_EMAIL_PASSWORD",
  "AUTH_DISABLE_SIGNUP",
  "AUTH_REQUIRE_EMAIL_VERIFICATION",
  "AUTH_ALLOWED_EMAIL_DOMAINS",
  "AUTH_BLOCK_LEAKED_PASSWORDS",
  "AUTH_ALLOW_TWO_FACTOR",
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
}
function restoreEnv() {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetEnvForTests();
}

const ALL_INTEGRATIONS = {
  GOOGLE_CLIENT_ID: "google-id",
  GOOGLE_CLIENT_SECRET: "google-secret",
  GITHUB_CLIENT_ID: "github-id",
  GITHUB_CLIENT_SECRET: "github-secret",
  TURNSTILE_SITE_KEY: "site-key",
  TURNSTILE_SECRET_KEY: "turnstile-secret",
};

const originalLogger = { error: logger.error, warn: logger.warn, info: logger.info };
const originalRepository = { ...PlatformSettingsRepository };
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;

beforeAll(() => {
  useRedisClientForTests(null);
  logger.error = (() => {}) as typeof logger.error;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.info = (() => {}) as typeof logger.info;
});

beforeEach(() => {
  captured = [];
  respond = () => [];
  installFakeDb();
  useEnv();
  AuthSettingsStore.setForTests(null);
  useAuthForTests(undefined);
});

afterEach(() => {
  fakeDb = undefined;
  Object.assign(PlatformSettingsRepository, originalRepository);
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
  AuthSettingsStore.stopRefreshing();
  AuthSettingsStore.setForTests(null);
  useAuthForTests(undefined);
  restoreEnv();
});

afterAll(() => {
  fakeDb = undefined;
  useRedisClientForTests(undefined);
  useAuthForTests(undefined);
  AuthSettingsStore.setForTests(null);
  restoreEnv();
  Object.assign(logger, originalLogger);
});

const settingsWith = (patch: Partial<AuthSettings> = {}): AuthSettings => ({ ...defaultAuthSettings(), ...patch });

// ---------------------------------------------------------------- repository

describe("PlatformSettingsRepository", () => {
  it("reads one row by key", async () => {
    respond = (query) =>
      query.includes('"platform_settings"') ? [["auth", { signUp: false }, "2026-12-01T10:00:00.000Z", null]] : [];
    const row = await PlatformSettingsRepository.get("auth");
    expect(row?.value).toEqual({ signUp: false });
    expect(row?.updatedAt).toBeInstanceOf(Date);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.query).toContain('from "platform_settings" where "platform_settings"."key" = $1');
    expect(captured[0]!.params[0]).toBe("auth");
  });

  it("returns null when there is no row or no database", async () => {
    expect(await PlatformSettingsRepository.get("auth")).toBeNull();
    fakeDb = null;
    expect(await PlatformSettingsRepository.get("auth")).toBeNull();
  });

  it("upserts the value with who changed it", async () => {
    await PlatformSettingsRepository.set("auth", { signUp: false }, "11111111-1111-4111-8111-111111111111");
    expect(captured).toHaveLength(1);
    const { query, params } = captured[0]!;
    expect(query).toContain('insert into "platform_settings"');
    expect(query).toContain('on conflict ("key") do update set');
    expect(params).toContain("auth");
    expect(params).toContain("11111111-1111-4111-8111-111111111111");
    expect(params.some((param) => typeof param === "string" && param.includes('"signUp":false'))).toBe(true);
  });

  it("refuses to write without a database", async () => {
    fakeDb = null;
    await expect(PlatformSettingsRepository.set("auth", {}, null)).rejects.toThrow("Database is not configured");
  });
});

// ---------------------------------------------------------------- store

describe("AuthSettingsStore", () => {
  it("returns the env defaults before anything is loaded, read lazily", () => {
    useEnv({ AUTH_DISABLE_SIGNUP: "true" });
    expect(AuthSettingsStore.isLoaded()).toBe(false);
    expect(AuthSettingsStore.current()).toEqual(defaultAuthSettings());
    expect(AuthSettingsStore.current().signUp).toBe(false);
    // Cached: a later env change does not apply until the store is reset.
    useEnv({ AUTH_DISABLE_SIGNUP: "false" });
    expect(AuthSettingsStore.current().signUp).toBe(false);
    expect(captured).toEqual([]);
  });

  it("loads the stored row on top of the env defaults", async () => {
    respond = (query) =>
      query.includes('"platform_settings"')
        ? [["auth", { signUp: false, allowedEmailDomains: ["acme.com"], bogus: 1 }, "2026-12-01T10:00:00.000Z", null]]
        : [];
    const loaded = await AuthSettingsStore.load();
    expect(loaded).toEqual(settingsWith({ signUp: false, allowedEmailDomains: ["acme.com"] }));
    expect(AuthSettingsStore.current()).toEqual(loaded);
    expect(AuthSettingsStore.isLoaded()).toBe(true);
    expect(captured[0]!.params[0]).toBe("auth");
  });

  it("loads the env defaults when nothing is stored or there is no database", async () => {
    expect(await AuthSettingsStore.load()).toEqual(defaultAuthSettings());
    expect(AuthSettingsStore.isLoaded()).toBe(true);
    AuthSettingsStore.setForTests(null);
    fakeDb = null;
    expect(await AuthSettingsStore.load()).toEqual(defaultAuthSettings());
  });

  it("keeps the previous settings when loading fails", async () => {
    const previous = settingsWith({ signUp: false, twoFactor: false });
    AuthSettingsStore.setForTests(previous);
    respond = () => {
      throw new Error("connection refused");
    };
    const warnings: unknown[] = [];
    logger.warn = ((...args: unknown[]) => warnings.push(args)) as typeof logger.warn;
    try {
      expect(await AuthSettingsStore.load()).toEqual(previous);
      expect(AuthSettingsStore.current()).toEqual(previous);
      expect(warnings).toHaveLength(1);
    } finally {
      logger.warn = (() => {}) as typeof logger.warn;
    }
  });

  it("is not marked loaded when the first load fails, and falls back to the env defaults", async () => {
    respond = () => {
      throw new Error("down");
    };
    expect(await AuthSettingsStore.load()).toEqual(defaultAuthSettings());
    expect(AuthSettingsStore.isLoaded()).toBe(false);
  });

  it("saves only the overrides, applies them on top of the env defaults at once and tells listeners", async () => {
    const seen: AuthSettings[] = [];
    const stop = AuthSettingsStore.onChange((settings) => seen.push(settings));
    try {
      const saved = await AuthSettingsStore.save({ signUp: false, github: false }, "user-1");
      const next = settingsWith({ signUp: false, github: false });
      expect(saved).toEqual(next);
      expect(AuthSettingsStore.current()).toEqual(next);
      expect(seen).toEqual([next]);
      const write = captured.find((entry) => entry.query.includes('insert into "platform_settings"'))!;
      const stored = write.params.find((param) => typeof param === "string" && param.startsWith("{"));
      expect(JSON.parse(String(stored))).toEqual({ signUp: false, github: false });
      expect(write.params).toContain("user-1");
    } finally {
      stop();
    }
  });

  it("keeps following the env defaults for fields that were never overridden", async () => {
    let row: Record<string, unknown> | null = null;
    respond = (query, params) => {
      if (query.includes('insert into "platform_settings"')) row = JSON.parse(String(params[1]));
      if (query.includes('from "platform_settings"') && row) return [["auth", row, "2026-12-01T10:00:00.000Z", null]];
      return [];
    };
    await AuthSettingsStore.save({ signUp: false }, null);
    expect(AuthSettingsStore.current().requireEmailVerification).toBe(true);
    useEnv({ AUTH_REQUIRE_EMAIL_VERIFICATION: "false", AUTH_ALLOW_TWO_FACTOR: "false" });
    const reloaded = await AuthSettingsStore.load();
    expect(reloaded).toMatchObject({ signUp: false, requireEmailVerification: false, twoFactor: false });
  });

  it("reads the stored overrides, keeping each valid field", async () => {
    let value: unknown = null;
    respond = (query) =>
      query.includes('from "platform_settings"') && value !== null ? [["auth", value, "2026-12-01T10:00:00.000Z", null]] : [];
    expect(await AuthSettingsStore.storedOverrides()).toEqual({});
    value = { signUp: false, allowedEmailDomains: [" Acme.COM "] };
    expect(await AuthSettingsStore.storedOverrides()).toEqual({ signUp: false, allowedEmailDomains: ["acme.com"] });
    for (const invalid of [{ signUp: "no" }, { allowedEmailDomains: ["not a domain"] }]) {
      value = invalid;
      expect(await AuthSettingsStore.storedOverrides()).toEqual({});
    }
    // One bad or retired key does not drop the valid overrides beside it.
    value = { signUp: false, retired: true, requireEmailVerification: "maybe" };
    expect(await AuthSettingsStore.storedOverrides()).toEqual({ signUp: false });
    fakeDb = null;
    expect(await AuthSettingsStore.storedOverrides()).toEqual({});
  });

  it("lets a failure to read the stored overrides surface", async () => {
    respond = () => {
      throw new Error("down");
    };
    await expect(AuthSettingsStore.storedOverrides()).rejects.toThrow();
  });

  it("does not apply the settings when saving fails", async () => {
    const before = AuthSettingsStore.current();
    respond = () => {
      throw new Error("write failed");
    };
    await expect(AuthSettingsStore.save({ signUp: false }, "user-1")).rejects.toThrow(/platform_settings/);
    expect(AuthSettingsStore.current()).toEqual(before);
  });

  it("calls listeners only when the settings actually change, and not after unsubscribing", async () => {
    const seen: AuthSettings[] = [];
    const stop = AuthSettingsStore.onChange((settings) => seen.push(settings));
    try {
      AuthSettingsStore.current();
      await AuthSettingsStore.load(); // same as the defaults: no change
      expect(seen).toEqual([]);
      await AuthSettingsStore.save({ signUp: false }, null);
      await AuthSettingsStore.save({ signUp: false }, null);
      expect(seen).toHaveLength(1);
      stop();
      await AuthSettingsStore.save({ signUp: true }, null);
      expect(seen).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it("re-reads every 15 seconds once started, starts only once and stops", async () => {
    const intervals: Array<{ fn: () => void; ms: number; handle: { unref: () => void; unrefCalled: boolean } }> = [];
    const cleared: unknown[] = [];
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      const handle = {
        unrefCalled: false,
        unref() {
          this.unrefCalled = true;
        },
      };
      intervals.push({ fn, ms, handle });
      return handle;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((handle: unknown) => {
      cleared.push(handle);
    }) as typeof clearInterval;

    AuthSettingsStore.startRefreshing();
    AuthSettingsStore.startRefreshing();
    expect(intervals).toHaveLength(1);
    expect(intervals[0]!.ms).toBe(15_000);
    expect(intervals[0]!.handle.unrefCalled).toBe(true);

    respond = (query) =>
      query.includes('"platform_settings"') ? [["auth", { twoFactor: false }, "2026-12-01T10:00:00.000Z", null]] : [];
    intervals[0]!.fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(AuthSettingsStore.current().twoFactor).toBe(false);

    AuthSettingsStore.stopRefreshing();
    expect(cleared).toEqual([intervals[0]!.handle]);
    AuthSettingsStore.stopRefreshing();
    expect(cleared).toHaveLength(1);
    AuthSettingsStore.startRefreshing();
    expect(intervals).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- account rules

const isUserCount = (query: string) => query.includes('from "users"') && query.includes("count(");
const isInvitation = (query: string) => query.includes('from "tenant_invitations"');
const isPromotion = (query: string) => query.startsWith('update "users"');

const isMembership = (query: string) => query.startsWith('insert into "tenant_members"');

function db(options: { users?: number; invitation?: boolean; promoted?: boolean; membershipFails?: boolean } = {}) {
  respond = (query) => {
    if (isUserCount(query)) return [[options.users ?? 0]];
    if (isInvitation(query)) return options.invitation ? [["inv-1"]] : [];
    if (isPromotion(query)) return options.promoted === false ? [] : [["user-1"]];
    if (isMembership(query) && options.membershipFails) throw new Error("tenant_members unavailable");
    return [];
  };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as InstanceType<typeof APIError>;
  }
  throw new Error("expected the account to be refused");
}

describe("countHumanUsers", () => {
  it("counts users other than the service user", async () => {
    db({ users: 3 });
    expect(await countHumanUsers()).toBe(3);
    expect(captured[0]!.query).toContain('"users"."role" <> $1');
    expect(captured[0]!.params).toEqual(["service"]);
  });

  it("is 0 without a database or rows", async () => {
    respond = () => [];
    expect(await countHumanUsers()).toBe(0);
    fakeDb = null;
    expect(await countHumanUsers()).toBe(0);
  });
});

describe("assertAccountMayBeCreated", () => {
  const effective = (patch: Partial<AuthSettings>) => effectiveAuthSettings(settingsWith(patch));
  // The rules only apply once the stored settings are known.
  beforeEach(() => AuthSettingsStore.setForTests(settingsWith()));

  it("refuses with a 503 until the stored settings have been loaded", async () => {
    AuthSettingsStore.setForTests(null);
    const error = await refusal(assertAccountMayBeCreated("a@acme.test", effective({ signUp: true })));
    expect(error).toBeInstanceOf(APIError);
    expect(error.status).toBe("SERVICE_UNAVAILABLE");
    expect(error.statusCode).toBe(503);
    expect(error.message).toContain("not available yet");
    expect(captured).toEqual([]);
  });

  it("accepts once a load succeeded, even with nothing stored", async () => {
    AuthSettingsStore.setForTests(null);
    await AuthSettingsStore.load();
    await expect(assertAccountMayBeCreated("a@acme.test", effective({ signUp: true }))).resolves.toBeUndefined();
  });

  it("stays closed when the first load fails", async () => {
    AuthSettingsStore.setForTests(null);
    respond = () => {
      throw new Error("down");
    };
    await AuthSettingsStore.load();
    expect((await refusal(assertAccountMayBeCreated("a@acme.test", effective({ signUp: true })))).statusCode).toBe(503);
  });

  it("reserves the service key's system address, in any case", async () => {
    for (const email of ["service@rinci.local", " Service@RINCI.local "]) {
      const error = await refusal(assertAccountMayBeCreated(email, effective({ signUp: true })));
      expect(error.statusCode).toBe(403);
      expect(error.message).toContain("reserved");
    }
  });

  it("refuses an address the social provider has not verified when sign-up is restricted", async () => {
    db({ users: 2, invitation: true });
    for (const patch of [{ allowedEmailDomains: ["acme.com"] }, { signUp: false }]) {
      const error = await refusal(
        assertAccountMayBeCreated("a@acme.com", effective(patch), { emailVerifiedByProvider: false }),
      );
      expect(error.statusCode).toBe(403);
      expect(error.message).toContain("Verify this email address with your sign-in provider first");
    }
  });

  it("does not ask for provider verification when sign-up is open to every domain", async () => {
    await expect(
      assertAccountMayBeCreated("a@anywhere.test", effective({ signUp: true }), { emailVerifiedByProvider: false }),
    ).resolves.toBeUndefined();
  });

  it("accepts a provider-verified address under the same restrictions", async () => {
    db({ users: 2, invitation: true });
    await expect(
      assertAccountMayBeCreated("a@acme.com", effective({ signUp: false, allowedEmailDomains: ["acme.com"] }), {
        emailVerifiedByProvider: true,
      }),
    ).resolves.toBeUndefined();
  });

  it("refuses addresses outside the allowed domains with a 403, whatever else is set", async () => {
    db({ users: 0, invitation: true });
    const error = await refusal(assertAccountMayBeCreated("a@evil.test", effective({ allowedEmailDomains: ["acme.com"] })));
    expect(error).toBeInstanceOf(APIError);
    expect(error.status).toBe("FORBIDDEN");
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("email domain");
    // Domain is checked first, before any query.
    expect(captured).toEqual([]);
  });

  it("allows the allowed domains and their subdomains, any case", async () => {
    const settings = effective({ allowedEmailDomains: ["acme.com"] });
    await expect(assertAccountMayBeCreated("A@ACME.com", settings)).resolves.toBeUndefined();
    await expect(assertAccountMayBeCreated("a@eu.acme.com", settings)).resolves.toBeUndefined();
  });

  it("allows anyone while sign-up is open, without querying", async () => {
    db({ users: 5 });
    await expect(assertAccountMayBeCreated("a@anywhere.test", effective({ signUp: true }))).resolves.toBeUndefined();
    expect(captured).toEqual([]);
  });

  it("with sign-up closed, allows the very first account", async () => {
    db({ users: 0 });
    await expect(assertAccountMayBeCreated("first@acme.test", effective({ signUp: false }))).resolves.toBeUndefined();
    expect(captured.some((entry) => isInvitation(entry.query))).toBe(false);
  });

  it("with sign-up closed, allows an address with a pending, unexpired invitation", async () => {
    db({ users: 2, invitation: true });
    const before = Date.now();
    await expect(assertAccountMayBeCreated("  Invited@Acme.TEST ", effective({ signUp: false }))).resolves.toBeUndefined();
    const lookup = captured.find((entry) => isInvitation(entry.query))!;
    expect(lookup.query).toContain('lower("tenant_invitations"."email") = $1');
    expect(lookup.query).toContain('"tenant_invitations"."status" = $2');
    expect(lookup.query).toContain('"tenant_invitations"."expires_at" > $3');
    expect(lookup.params[0]).toBe("invited@acme.test");
    expect(lookup.params[1]).toBe("pending");
    expect(Date.parse(String(lookup.params[2]))).toBeGreaterThanOrEqual(before - 1000);
  });

  it("with sign-up closed, refuses everyone else with a 403", async () => {
    db({ users: 2, invitation: false });
    const error = await refusal(assertAccountMayBeCreated("stranger@acme.test", effective({ signUp: false })));
    expect(error).toBeInstanceOf(APIError);
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("Sign-up is closed");
    // Without a code, a social sign-in ends on bare JSON instead of the sign-in page.
    expect(error.body?.code).toBe("SIGN_UP_CLOSED");
  });
});

describe("promoteFirstUser", () => {
  it("makes the only human user a verified platform admin", async () => {
    db({ users: 1 });
    expect(await promoteFirstUser("user-1")).toBe(true);
    const update = captured.find((entry) => isPromotion(entry.query))!;
    const param = (column: string) => {
      const index = update.query.match(new RegExp(`set .*"${column}" = \\$(\\d+)`))?.[1];
      return index ? update.params[Number(index) - 1] : "missing";
    };
    expect(param("role")).toBe("admin");
    expect(param("email_verified")).toBe(true);
    // Never touches the service user.
    expect(update.query).toMatch(/where \("users"\."id" = \$\d+ and "users"\."role" <> \$\d+\)/);
    expect(update.params).toContain("user-1");
    expect(update.params).toContain("service");
    expect(update.query).toContain('returning "id"');
  });

  it("makes the first admin owner of the default tenant", async () => {
    db({ users: 1 });
    expect(await promoteFirstUser("user-1")).toBe(true);
    const insert = captured.find((entry) => isMembership(entry.query))!;
    expect(insert).toBeDefined();
    expect(insert.query).toContain('on conflict ("tenant_id","user_id") do update set "role" = $');
    expect(insert.params).toContain(dbSchema.DEFAULT_TENANT_ID);
    expect(insert.params).toContain("user-1");
    expect(insert.params.filter((param) => param === "owner")).toHaveLength(2);
    // Promotion comes first.
    expect(captured.findIndex((entry) => isPromotion(entry.query))).toBeLessThan(captured.indexOf(insert));
  });

  it("still reports the promotion when the default-tenant membership cannot be written", async () => {
    db({ users: 1, membershipFails: true });
    const warnings: unknown[] = [];
    logger.warn = ((...args: unknown[]) => warnings.push(args)) as typeof logger.warn;
    try {
      expect(await promoteFirstUser("user-1")).toBe(true);
      expect(warnings).toHaveLength(1);
    } finally {
      logger.warn = (() => {}) as typeof logger.warn;
    }
  });

  it("reports false and adds no membership when the row is not updated (for example the service user)", async () => {
    db({ users: 1, promoted: false });
    expect(await promoteFirstUser("service-user")).toBe(false);
    expect(captured.some((entry) => isMembership(entry.query))).toBe(false);
  });

  it("does nothing once there is more than one human user, or none", async () => {
    for (const users of [0, 2, 10]) {
      captured = [];
      db({ users });
      expect(await promoteFirstUser("user-1")).toBe(false);
      expect(captured.some((entry) => isPromotion(entry.query))).toBe(false);
    }
  });

  it("does nothing with AUTH_FIRST_USER_ADMIN off", async () => {
    useEnv({ AUTH_FIRST_USER_ADMIN: "false" });
    db({ users: 1 });
    expect(await promoteFirstUser("user-1")).toBe(false);
    expect(captured).toEqual([]);
  });

  it("does nothing without a database", async () => {
    fakeDb = null;
    expect(await promoteFirstUser("user-1")).toBe(false);
  });
});

// ---------------------------------------------------------------- Better Auth instance

type Plugin = { id: string; options?: Record<string, unknown> };
const pluginIds = () => (getAuth().options.plugins as Plugin[]).map((plugin) => plugin.id);

describe("getAuth and the sign-in settings", () => {
  it("builds one instance and reuses it while the effective settings stay the same", () => {
    const first = getAuth();
    expect(getAuth()).toBe(first);
    AuthSettingsStore.setForTests(settingsWith());
    expect(getAuth()).toBe(first);
  });

  it("builds a new instance when the effective settings change", () => {
    const first = getAuth();
    AuthSettingsStore.setForTests(settingsWith({ requireEmailVerification: false }));
    const second = getAuth();
    expect(second).not.toBe(first);
    expect(getAuth()).toBe(second);
  });

  it("does not rebuild for a change that has no effect (an unconfigured provider)", () => {
    AuthSettingsStore.setForTests(settingsWith({ google: true }));
    const first = getAuth();
    AuthSettingsStore.setForTests(settingsWith({ google: false }));
    expect(getAuth()).toBe(first);
  });

  it("passes email and password and verification settings through", () => {
    AuthSettingsStore.setForTests(settingsWith({ emailPassword: true, requireEmailVerification: true }));
    let options = getAuth().options;
    expect(options.emailAndPassword?.enabled).toBe(true);
    expect(options.emailAndPassword?.requireEmailVerification).toBe(true);
    expect(options.emailAndPassword?.disableSignUp).toBe(false);
    expect(options.emailVerification?.sendOnSignUp).toBe(true);

    AuthSettingsStore.setForTests(settingsWith({ emailPassword: false, requireEmailVerification: false }));
    options = getAuth().options;
    expect(options.emailAndPassword?.enabled).toBe(false);
    expect(options.emailAndPassword?.requireEmailVerification).toBe(false);
    expect(options.emailVerification?.sendOnSignUp).toBe(false);
  });

  it("adds a social provider only when it is on and configured", () => {
    AuthSettingsStore.setForTests(settingsWith({ google: true, github: true }));
    expect(Object.keys(getAuth().options.socialProviders ?? {})).toEqual([]);

    useEnv(ALL_INTEGRATIONS);
    expect(getAuth().options.socialProviders).toEqual({
      google: { clientId: "google-id", clientSecret: "google-secret", prompt: "select_account" },
      github: { clientId: "github-id", clientSecret: "github-secret" },
    });

    AuthSettingsStore.setForTests(settingsWith({ google: false, github: true }));
    expect(Object.keys(getAuth().options.socialProviders ?? {})).toEqual(["github"]);
  });

  it("adds the Turnstile check only when it is on and both keys are set", () => {
    AuthSettingsStore.setForTests(settingsWith({ turnstile: true }));
    expect(pluginIds()).not.toContain("captcha");

    useEnv({ TURNSTILE_SITE_KEY: "site-key" });
    expect(pluginIds()).not.toContain("captcha");

    useEnv(ALL_INTEGRATIONS);
    useAuthForTests(undefined);
    const captcha = (getAuth().options.plugins as Plugin[]).find((plugin) => plugin.id === "captcha");
    expect(captcha?.options).toMatchObject({
      provider: "cloudflare-turnstile",
      secretKey: "turnstile-secret",
      endpoints: ["/sign-up/email", "/sign-in/email", "/request-password-reset"],
    });

    AuthSettingsStore.setForTests(settingsWith({ turnstile: false }));
    expect(pluginIds()).not.toContain("captcha");
  });

  it("adds the leaked-password check only when it is on", () => {
    AuthSettingsStore.setForTests(settingsWith({ blockLeakedPasswords: false }));
    expect(pluginIds()).not.toContain("have-i-been-pwned");
    AuthSettingsStore.setForTests(settingsWith({ blockLeakedPasswords: true }));
    expect(pluginIds()).toContain("have-i-been-pwned");
  });

  it("always loads two-factor, organizations and API keys", () => {
    for (const twoFactor of [true, false]) {
      AuthSettingsStore.setForTests(settingsWith({ twoFactor }));
      expect(pluginIds()).toEqual(expect.arrayContaining(["two-factor", "organization", "api-key"]));
    }
  });

  it("asks for provider verification only for social sign-ups", async () => {
    AuthSettingsStore.setForTests(settingsWith({ allowedEmailDomains: ["acme.com"] }));
    const before = getAuth().options.databaseHooks!.user!.create!.before!;
    const unverified = { id: "u1", email: "a@acme.com", name: "A", emailVerified: false, createdAt: new Date(), updatedAt: new Date() };
    for (const path of ["/callback/google", "/callback/github", "/sign-in/social"]) {
      const error = await refusal(before(unverified as never, { path } as never) as Promise<unknown>);
      expect(error.message).toContain("sign-in provider");
    }
    await expect(before({ ...unverified, emailVerified: true } as never, { path: "/callback/google" } as never)).resolves.toBeDefined();
    // Email sign-up: Better Auth's own verification applies instead.
    await expect(before(unverified as never, { path: "/sign-up/email" } as never)).resolves.toBeDefined();
    await expect(before(unverified as never, null as never)).resolves.toBeDefined();
  });

  it("links accounts by email without trusting any provider blindly", () => {
    expect(getAuth().options.account?.accountLinking).toEqual({ enabled: true });
  });

  it("checks new accounts with the settings it was built with", async () => {
    AuthSettingsStore.setForTests(settingsWith({ allowedEmailDomains: ["acme.com"] }));
    const create = getAuth().options.databaseHooks!.user!.create!;
    const user = { id: "u1", email: "a@evil.test", name: "A", emailVerified: false, createdAt: new Date(), updatedAt: new Date() };
    const error = await refusal(create.before!(user as never, null as never) as Promise<unknown>);
    expect(error.statusCode).toBe(403);
    await expect(create.before!({ ...user, email: "a@acme.com" } as never, null as never)).resolves.toEqual({
      data: { ...user, email: "a@acme.com" },
    });
  });

  it("promotes the first account after it is created", async () => {
    db({ users: 1 });
    await getAuth().options.databaseHooks!.user!.create!.after!({ id: "user-1" } as never, null as never);
    expect(captured.some((entry) => isPromotion(entry.query))).toBe(true);
  });
});

async function runHook(path: string, body?: unknown) {
  const before = getAuth().options.hooks!.before! as unknown as (ctx: unknown) => Promise<unknown>;
  return before({ path, body, context: {}, headers: new Headers(), request: undefined });
}

describe("verification emails", () => {
  const originalSend = EmailService.send;
  let sent: Array<{ to: string; subject: string }> = [];
  beforeEach(() => {
    sent = [];
    EmailService.send = (async (data: { to: string; subject: string }) => {
      sent.push(data);
      return {} as never;
    }) as typeof EmailService.send;
  });
  afterEach(() => {
    EmailService.send = originalSend;
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
  const user = { id: "user-1", email: "a@acme.test", name: "A", emailVerified: false, createdAt: new Date(), updatedAt: new Date() };
  const send = () =>
    getAuth().options.emailVerification!.sendVerificationEmail!({ user, url: "https://x/verify", token: "t" } as never);

  it("skips users whose address is already verified (the promoted first admin)", async () => {
    respond = (query) => (query.includes('select "email_verified" from "users"') ? [[true]] : []);
    await send();
    await flush();
    expect(sent).toEqual([]);
    const lookup = captured.find((entry) => entry.query.includes('"email_verified"'))!;
    expect(lookup.query).toContain('where "users"."id" = $1');
    expect(lookup.params[0]).toBe("user-1");
  });

  it("sends to users who are not verified yet", async () => {
    respond = (query) => (query.includes('select "email_verified" from "users"') ? [[false]] : []);
    await send();
    await flush();
    expect(sent.map((email) => email.to)).toEqual(["a@acme.test"]);
  });

  it("sends when the user row is not found", async () => {
    await send();
    await flush();
    expect(sent).toHaveLength(1);
  });
});

describe("sign-up hook", () => {
  it("refuses an email sign-up with a 403 when sign-up is closed and there is no invitation", async () => {
    AuthSettingsStore.setForTests(settingsWith({ signUp: false }));
    db({ users: 2, invitation: false });
    const error = await refusal(runHook("/sign-up/email", { email: "stranger@acme.test", password: "x", name: "S" }));
    expect(error).toBeInstanceOf(APIError);
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("Sign-up is closed");
  });

  it("refuses an address outside the allowed domains with a 403", async () => {
    AuthSettingsStore.setForTests(settingsWith({ allowedEmailDomains: ["acme.com"] }));
    const error = await refusal(runHook("/sign-up/email", { email: "a@evil.test" }));
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("email domain");
  });

  it("lets allowed sign-ups, invited people and the first account through", async () => {
    AuthSettingsStore.setForTests(settingsWith({ signUp: true, allowedEmailDomains: ["acme.com"] }));
    await expect(runHook("/sign-up/email", { email: "a@acme.com" })).resolves.toBeUndefined();
    AuthSettingsStore.setForTests(settingsWith({ signUp: false }));
    db({ users: 2, invitation: true });
    await expect(runHook("/sign-up/email", { email: "invited@acme.test" })).resolves.toBeUndefined();
    db({ users: 0 });
    await expect(runHook("/sign-up/email", { email: "first@acme.test" })).resolves.toBeUndefined();
  });

  it("checks nothing on other paths or without an email in the body", async () => {
    AuthSettingsStore.setForTests(settingsWith({ signUp: false, allowedEmailDomains: ["acme.com"] }));
    db({ users: 2 });
    await expect(runHook("/sign-in/email", { email: "a@evil.test" })).resolves.toBeUndefined();
    await expect(runHook("/sign-up/email", {})).resolves.toBeUndefined();
    await expect(runHook("/sign-up/email")).resolves.toBeUndefined();
    expect(captured).toEqual([]);
  });

  it("answers 403 over HTTP instead of Better Auth's generic success", async () => {
    AuthSettingsStore.setForTests(settingsWith({ signUp: false, requireEmailVerification: true }));
    db({ users: 2, invitation: false });
    const response = await getAuth().handler(
      new Request("http://localhost:3000/api/identity/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify({ email: "stranger@acme.test", password: "a-long-password-1", name: "S" }),
      }),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Sign-up is closed");
    expect(captured.some((entry) => entry.query.startsWith('insert into "users"'))).toBe(false);
  });
});

describe("two-factor enrolment hook", () => {
  it("refuses /two-factor/enable with a 403 when two-factor is turned off", async () => {
    AuthSettingsStore.setForTests(settingsWith({ twoFactor: false }));
    const error = await refusal(runHook("/two-factor/enable"));
    expect(error).toBeInstanceOf(APIError);
    expect(error.statusCode).toBe(403);
    expect(error.message).toContain("Two-factor sign-in is turned off");
  });

  it("lets people who already use it verify and disable it", async () => {
    AuthSettingsStore.setForTests(settingsWith({ twoFactor: false }));
    for (const path of ["/two-factor/disable", "/two-factor/verify-totp", "/two-factor/verify-backup-code", "/sign-in/email"]) {
      await expect(runHook(path)).resolves.toBeUndefined();
    }
  });

  it("allows enabling when two-factor is on", async () => {
    AuthSettingsStore.setForTests(settingsWith({ twoFactor: true }));
    await expect(runHook("/two-factor/enable")).resolves.toBeUndefined();
  });

  it("answers 403 over HTTP before the session check when two-factor is off", async () => {
    AuthSettingsStore.setForTests(settingsWith({ twoFactor: false }));
    const request = () =>
      new Request("http://localhost:3000/api/identity/two-factor/enable", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify({ password: "correct horse battery" }),
      });
    expect((await getAuth().handler(request())).status).toBe(403);
    AuthSettingsStore.setForTests(settingsWith({ twoFactor: true }));
    // On: the hook lets it through and the endpoint wants a session.
    expect((await getAuth().handler(request())).status).toBe(401);
  });
});

