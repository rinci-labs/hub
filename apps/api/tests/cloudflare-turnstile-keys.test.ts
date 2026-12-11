/**
 * Turnstile keys: env first, then the keys the Cloudflare setup wizard stored
 * (loaded and refreshed with the sign-in settings store), as seen by the
 * integrations, the public sign-in config and the Better Auth captcha plugin.
 * Better Auth runs on drizzle with a fake postgres-js client (the pattern of
 * auth-settings-db.test.ts); platform_settings rows live in a Map.
 */
import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { drizzle } from "drizzle-orm/postgres-js";

import * as realDbClient from "../src/db/client";
import * as dbSchema from "../src/db/schema";

type Database = NonNullable<ReturnType<typeof realDbClient.getDatabase>>;

const realClient = { ...realDbClient };
let fakeDb: Database | null | undefined;
mock.module("../src/db/client", () => ({
  ...realClient,
  getDatabase: () => (fakeDb === undefined ? realClient.getDatabase() : fakeDb),
}));

const { resetEnvForTests } = await import("../src/config/env");
const { logger } = await import("../src/libs/logger");
const { useRedisClientForTests } = await import("../src/libs/redis");
const { getSecretBox } = await import("../src/libs/secrets");
const { getAuth, useAuthForTests } = await import("../src/libs/auth");
const { PlatformSettingsRepository } = await import("../src/modules/settings/repository");
const { AuthSettingsStore } = await import("../src/modules/settings/store");
const { AuthSettingsService, resetSetupStateForTests } = await import("../src/modules/settings/service");
const { authIntegrations, defaultAuthSettings } = await import("../src/modules/settings/auth-settings");
const { resetTurnstileKeysForTests, resolveTurnstileKeys, setStoredTurnstileKeys, turnstileKeysFingerprint } =
  await import("../src/modules/settings/turnstile-keys");
const { turnstileSecretAad } = await import("../src/modules/cloudflare/repository");

const SECRET_KEY = "a-tenant-secret-key-for-tests-0123456789";
const STORED_SECRET = "0x4AAAAAAAstored-widget-secret";

function installFakeDb() {
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe(query: string) {
      // One human user, so the install is past setup.
      const rows: unknown[][] = query.includes('from "users"') && query.includes("count(") ? [[1]] : [];
      return Object.assign(Promise.resolve(rows), { values: () => Promise.resolve(rows) });
    },
  };
  fakeDb = drizzle({ client: client as never, schema: dbSchema }) as unknown as Database;
}

const rows = new Map<string, Record<string, unknown>>();
const originalRepository = { ...PlatformSettingsRepository };
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error };
let logLines: unknown[][] = [];
const ENV_KEYS = ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "TENANT_SECRET_KEY"] as const;
const savedEnv = new Map<string, string | undefined>();

function useEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
}

function storeWidget(siteKey: string, secret = STORED_SECRET) {
  const box = getSecretBox(SECRET_KEY)!;
  rows.set("cloudflare", {
    hostname: "hub.example.com",
    turnstile: { siteKey, secret: box.encrypt(secret, turnstileSecretAad(siteKey)), name: "w", hostname: "hub.example.com" },
  });
}

type Plugin = { id: string; options?: Record<string, unknown> };
const captcha = () => (getAuth().options.plugins as Plugin[]).find((plugin) => plugin.id === "captcha");

beforeAll(() => {
  const capture = (...args: unknown[]) => {
    logLines.push(args);
  };
  logger.info = capture as typeof logger.info;
  logger.warn = capture as typeof logger.warn;
  logger.error = capture as typeof logger.error;
});

beforeEach(() => {
  rows.clear();
  logLines = [];
  installFakeDb();
  useEnv({ TENANT_SECRET_KEY: SECRET_KEY });
  PlatformSettingsRepository.get = async (key) => {
    const value = rows.get(key);
    return value ? { value: structuredClone(value), updatedAt: new Date() } : null;
  };
  PlatformSettingsRepository.set = async (key, value) => {
    rows.set(key, structuredClone(value));
  };
  useRedisClientForTests(null);
  AuthSettingsStore.setForTests(null);
  resetTurnstileKeysForTests();
  resetSetupStateForTests();
  useAuthForTests(undefined);
});

afterEach(() => {
  fakeDb = undefined;
  Object.assign(PlatformSettingsRepository, originalRepository);
  useRedisClientForTests(undefined);
  AuthSettingsStore.setForTests(null);
  resetTurnstileKeysForTests();
  resetSetupStateForTests();
  useAuthForTests(undefined);
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetEnvForTests();
});

afterAll(() => {
  Object.assign(logger, originalLogger);
});

describe("resolveTurnstileKeys", () => {
  it("has no keys by default", () => {
    expect(resolveTurnstileKeys()).toBeNull();
    expect(authIntegrations().turnstile).toBe(false);
    expect(defaultAuthSettings().turnstile).toBe(false);
  });

  it("uses the stored keys when env has none", () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    expect(resolveTurnstileKeys()).toEqual({ siteKey: "0xSTORED", secretKey: STORED_SECRET, source: "cloudflare" });
    expect(authIntegrations().turnstile).toBe(true);
  });

  it("prefers env keys, but only when both are set", () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    useEnv({ TENANT_SECRET_KEY: SECRET_KEY, TURNSTILE_SITE_KEY: "env-site" });
    expect(resolveTurnstileKeys()?.source).toBe("cloudflare");
    useEnv({ TENANT_SECRET_KEY: SECRET_KEY, TURNSTILE_SITE_KEY: "env-site", TURNSTILE_SECRET_KEY: "env-secret" });
    expect(resolveTurnstileKeys()).toEqual({ siteKey: "env-site", secretKey: "env-secret", source: "env" });
  });

  it("has a fingerprint without the secret that changes with the stored keys", () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    const first = turnstileKeysFingerprint();
    expect(first).not.toContain(STORED_SECRET);
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    expect(turnstileKeysFingerprint()).toBe(first);
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: "0x4AAAAAAArotated-secret" });
    expect(turnstileKeysFingerprint()).not.toBe(first);
    expect(turnstileKeysFingerprint()).not.toContain("rotated");
  });
});

describe("AuthSettingsStore.load and the stored keys", () => {
  it("loads and decrypts the stored keys with the settings, and follows changes", async () => {
    storeWidget("0xONE");
    await AuthSettingsStore.load();
    expect(resolveTurnstileKeys()).toEqual({ siteKey: "0xONE", secretKey: STORED_SECRET, source: "cloudflare" });
    // With keys present the env default turns Turnstile on.
    expect(AuthSettingsStore.current().turnstile).toBe(true);

    storeWidget("0xTWO", "0x4AAAAAAAsecond-secret");
    await AuthSettingsStore.load();
    expect(resolveTurnstileKeys()?.siteKey).toBe("0xTWO");

    rows.delete("cloudflare");
    await AuthSettingsStore.load();
    expect(resolveTurnstileKeys()).toBeNull();
  });

  it("ignores keys it cannot decrypt, without logging the ciphertext or secret", async () => {
    storeWidget("0xONE");
    useEnv({ TENANT_SECRET_KEY: "another-tenant-secret-key-0123456789abcd" });
    await AuthSettingsStore.load();
    expect(resolveTurnstileKeys()).toBeNull();
    const logged = JSON.stringify(logLines);
    expect(logged).toContain("could not be decrypted");
    expect(logged).not.toContain(STORED_SECRET);
    expect(logged).not.toContain(String((rows.get("cloudflare")!.turnstile as { secret: string }).secret));
  });

  it("keeps the previous keys when the database read fails", async () => {
    setStoredTurnstileKeys({ siteKey: "0xKEEP", secretKey: STORED_SECRET });
    PlatformSettingsRepository.get = async () => {
      throw new Error("db down");
    };
    await AuthSettingsStore.load();
    expect(resolveTurnstileKeys()?.siteKey).toBe("0xKEEP");
  });
});

describe("where the keys are used", () => {
  it("publicConfig returns the stored site key when Turnstile is on, never the secret", async () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: true });
    const config = await AuthSettingsService.publicConfig();
    expect(config.turnstileSiteKey).toBe("0xSTORED");
    expect(JSON.stringify(config)).not.toContain(STORED_SECRET);

    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: false });
    expect((await AuthSettingsService.publicConfig()).turnstileSiteKey).toBeNull();
  });

  it("publicConfig prefers the env site key", async () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    useEnv({ TENANT_SECRET_KEY: SECRET_KEY, TURNSTILE_SITE_KEY: "env-site", TURNSTILE_SECRET_KEY: "env-secret" });
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: true });
    expect((await AuthSettingsService.publicConfig()).turnstileSiteKey).toBe("env-site");
  });

  it("Better Auth picks up stored keys without a restart and rebuilds when they change", () => {
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: true });
    expect(captcha()).toBeUndefined();

    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    const first = getAuth();
    expect(captcha()?.options).toMatchObject({ provider: "cloudflare-turnstile", secretKey: STORED_SECRET });
    expect(getAuth()).toBe(first);

    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: "0x4AAAAAAArotated-secret" });
    expect(getAuth()).not.toBe(first);
    expect(captcha()?.options).toMatchObject({ secretKey: "0x4AAAAAAArotated-secret" });
  });

  it("Better Auth uses the env secret over the stored one", () => {
    setStoredTurnstileKeys({ siteKey: "0xSTORED", secretKey: STORED_SECRET });
    useEnv({ TENANT_SECRET_KEY: SECRET_KEY, TURNSTILE_SITE_KEY: "env-site", TURNSTILE_SECRET_KEY: "env-secret" });
    AuthSettingsStore.setForTests({ ...defaultAuthSettings(), turnstile: true });
    expect(captcha()?.options).toMatchObject({ secretKey: "env-secret" });
  });
});
