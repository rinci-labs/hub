import "./support/eden-env";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../src/db/schema";
import { AppError, ErrorCode } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import { useRedisClientForTests } from "../src/libs/redis";
import type { AuthContext, AuthMethod, AuthScope, TenantRole, UserRole } from "../src/modules/auth/types";
import {
  effectiveSettings,
  NEW_TENANT_SETTINGS,
  normalizeDomain,
  requirePlatformAdmin,
  requireScopeOrTenantAdmin,
  requireTenant,
  requireTenantRole,
  roleAtLeast,
  slugify,
  SLUG_PATTERN,
  verificationRecordName,
  verificationRecordValue,
} from "../src/modules/tenants/policy";
import {
  aiRequestsPerMinute,
  aiTokensPerDay,
  emailsPerMinute,
  serviceRequestsPerMinute,
  TenantQuota,
} from "../src/modules/tenants/quota";

const ENV_KEYS = [
  "TENANT_DEFAULT_EMAILS_PER_MINUTE",
  "TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE",
  "TENANT_DEFAULT_AI_TOKENS_PER_DAY",
  "TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const originalWarn = logger.warn;

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  resetEnvForTests();
}

beforeAll(() => {
  useRedisClientForTests(null);
  logger.warn = (() => {}) as typeof logger.warn;
});

afterEach(() => setEnv({}));

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetEnvForTests();
  useRedisClientForTests(undefined);
  logger.warn = originalWarn;
});

const tenant = (settings: TenantSettings = {}) => ({ id: `quota-${crypto.randomUUID()}`, settings });

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected a rejection");
}

describe("tenant quota limits", () => {
  it("reads limits from tenant settings, else from env defaults", () => {
    setEnv({});
    expect(emailsPerMinute({})).toBe(120);
    expect(aiRequestsPerMinute({})).toBe(60);
    expect(aiTokensPerDay({})).toBe(1_000_000);
    expect(serviceRequestsPerMinute({})).toBe(120);

    setEnv({
      TENANT_DEFAULT_EMAILS_PER_MINUTE: "7",
      TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE: "8",
      TENANT_DEFAULT_AI_TOKENS_PER_DAY: "0",
      TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: "9",
    });
    expect(emailsPerMinute({})).toBe(7);
    expect(aiRequestsPerMinute({})).toBe(8);
    expect(aiTokensPerDay({})).toBe(0);
    expect(serviceRequestsPerMinute({})).toBe(9);

    const settings: TenantSettings = {
      emailsPerMinute: 1,
      aiRequestsPerMinute: 2,
      aiTokensPerDay: 3,
      serviceRequestsPerMinute: 4,
    };
    expect(emailsPerMinute(settings)).toBe(1);
    expect(aiRequestsPerMinute(settings)).toBe(2);
    expect(aiTokensPerDay(settings)).toBe(3);
    expect(serviceRequestsPerMinute(settings)).toBe(4);
  });

  it("keeps an explicit 0 token budget from the tenant instead of the env default", () => {
    setEnv({ TENANT_DEFAULT_AI_TOKENS_PER_DAY: "500" });
    expect(aiTokensPerDay({ aiTokensPerDay: 0 })).toBe(0);
  });

  it("allows emails up to the per-minute budget, then answers 429", async () => {
    const t = tenant({ emailsPerMinute: 2 });
    await TenantQuota.consumeEmail(t);
    await TenantQuota.consumeEmail(t);
    const error = await rejection(TenantQuota.consumeEmail(t));
    expect(error.statusCode).toBe(429);
    expect(error.message).toMatch(/^Tenant email limit of 2\/minute exceeded; retry in \d+s$/);
  });

  it("uses the env default email budget when the tenant sets none", async () => {
    setEnv({ TENANT_DEFAULT_EMAILS_PER_MINUTE: "1" });
    const t = tenant();
    await TenantQuota.consumeEmail(t);
    const error = await rejection(TenantQuota.consumeEmail(t));
    expect(error.message).toContain("Tenant email limit of 1/minute exceeded");
  });

  it("counts budgets per tenant", async () => {
    const a = tenant({ emailsPerMinute: 1 });
    const b = tenant({ emailsPerMinute: 1 });
    await TenantQuota.consumeEmail(a);
    await TenantQuota.consumeEmail(b);
    await expect(TenantQuota.consumeEmail(a)).rejects.toMatchObject({ statusCode: 429 });
  });

  it("keeps channels in separate budgets", async () => {
    const t = tenant({ emailsPerMinute: 1, aiRequestsPerMinute: 1, serviceRequestsPerMinute: 1 });
    await TenantQuota.consumeEmail(t);
    await TenantQuota.consumeAiRequest(t);
    await TenantQuota.consumeServiceRequest(t);
    await expect(TenantQuota.consumeEmail(t)).rejects.toMatchObject({ statusCode: 429 });
  });

  it("limits AI requests per minute", async () => {
    const t = tenant({ aiRequestsPerMinute: 1 });
    await TenantQuota.consumeAiRequest(t);
    const error = await rejection(TenantQuota.consumeAiRequest(t));
    expect(error.statusCode).toBe(429);
    expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(error.message).toMatch(/^Tenant AI limit of 1 requests\/minute exceeded; retry in \d+s$/);
  });

  it("refuses AI requests once the token budget is used up", async () => {
    const t = tenant({ aiTokensPerDay: 100, aiRequestsPerMinute: 1000 });
    await TenantQuota.consumeAiRequest(t);
    await TenantQuota.addAiTokens(t, 99);
    await TenantQuota.consumeAiRequest(t);
    await TenantQuota.addAiTokens(t, 1);
    const error = await rejection(TenantQuota.consumeAiRequest(t));
    expect(error.statusCode).toBe(429);
    expect(error.message).toMatch(/^Tenant AI token budget of 100\/24h is used up; retry in \d+s$/);
    // A refused call does not count against the request budget.
    const window = await TenantQuota.aiTokenWindow(t);
    expect(window.used).toBe(100);
    expect(window.limit).toBe(100);
  });

  it("does not count a request that the token budget refuses", async () => {
    const t = tenant({ aiTokensPerDay: 10, aiRequestsPerMinute: 1 });
    await TenantQuota.addAiTokens(t, 10);
    await expect(TenantQuota.consumeAiRequest(t)).rejects.toMatchObject({ statusCode: 429 });
    // Raise the token budget: the one request per minute is still available.
    await expect(TenantQuota.consumeAiRequest({ ...t, settings: { aiTokensPerDay: 1000, aiRequestsPerMinute: 1 } })).resolves.toBeUndefined();
  });

  it("treats a token budget of 0 as unlimited", async () => {
    const t = tenant({ aiTokensPerDay: 0, aiRequestsPerMinute: 1000 });
    await TenantQuota.addAiTokens(t, 5_000_000);
    await expect(TenantQuota.consumeAiRequest(t)).resolves.toBeUndefined();
    const window = await TenantQuota.aiTokenWindow(t);
    expect(window.limit).toBe(0);
    expect(window.used).toBe(0);
  });

  it("ignores zero and negative token counts", async () => {
    const t = tenant({ aiTokensPerDay: 100 });
    await TenantQuota.addAiTokens(t, 0);
    await TenantQuota.addAiTokens(t, -50);
    expect((await TenantQuota.aiTokenWindow(t)).used).toBe(0);
  });

  it("reports the token window with an ISO reset time about 24h ahead", async () => {
    const t = tenant({ aiTokensPerDay: 1000 });
    await TenantQuota.addAiTokens(t, 42);
    const window = await TenantQuota.aiTokenWindow(t);
    expect(window.used).toBe(42);
    const resetIn = Date.parse(window.resetAt) - Date.now();
    expect(resetIn).toBeGreaterThan(23 * 3600_000);
    expect(resetIn).toBeLessThanOrEqual(24 * 3600_000);
  });

  it("limits service gateway calls per minute with the env default", async () => {
    setEnv({ TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: "2" });
    const t = tenant();
    await TenantQuota.consumeServiceRequest(t);
    await TenantQuota.consumeServiceRequest(t);
    const error = await rejection(TenantQuota.consumeServiceRequest(t));
    expect(error.statusCode).toBe(429);
    expect(error.message).toMatch(/^Tenant service gateway limit of 2 calls\/minute exceeded; retry in \d+s$/);
  });

  it("lets tenant settings raise the service budget above the env default", async () => {
    setEnv({ TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: "1" });
    const t = tenant({ serviceRequestsPerMinute: 3 });
    for (let i = 0; i < 3; i += 1) await TenantQuota.consumeServiceRequest(t);
    await expect(TenantQuota.consumeServiceRequest(t)).rejects.toMatchObject({ statusCode: 429 });
  });
});

// ---------------------------------------------------------------- policy

function ctx(options: {
  role?: TenantRole;
  userRole?: UserRole;
  method?: AuthMethod;
  scopes?: AuthScope[];
  tenant?: boolean;
} = {}): AuthContext {
  return {
    user: { id: "user-1", email: "a@acme.test", role: options.userRole ?? "user" },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant:
      options.tenant === false
        ? null
        : { id: "tenant-1", slug: "acme", name: "Acme", role: options.role ?? "member", settings: {} },
  };
}

describe("tenant policy guards", () => {
  it("requireTenant returns the tenant or explains how to pick one", () => {
    expect(requireTenant(ctx()).id).toBe("tenant-1");
    try {
      requireTenant(ctx({ tenant: false }));
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toMatchObject({
        statusCode: 403,
        code: "FORBIDDEN",
        message: "No tenant selected. Send an x-tenant-id header or create a tenant first.",
      });
    }
  });

  it("ranks roles owner > admin > member", () => {
    expect(roleAtLeast("owner", "admin")).toBe(true);
    expect(roleAtLeast("admin", "admin")).toBe(true);
    expect(roleAtLeast("admin", "owner")).toBe(false);
    expect(roleAtLeast("member", "member")).toBe(true);
    expect(roleAtLeast("member", "admin")).toBe(false);
  });

  it("requireTenantRole names the missing role", () => {
    expect(() => requireTenantRole(ctx({ role: "admin" }), "owner")).toThrow("Tenant owner role required");
    expect(() => requireTenantRole(ctx({ role: "member" }), "admin")).toThrow("Tenant admin role required");
    expect(requireTenantRole(ctx({ role: "member" }), "member").id).toBe("tenant-1");
  });

  it("lets platform admins act on any tenant whatever their tenant role", () => {
    for (const userRole of ["admin", "manager", "service"] as const) {
      expect(requireTenantRole(ctx({ role: "member", userRole }), "owner").id).toBe("tenant-1");
    }
  });

  it("still needs a tenant for platform admins", () => {
    expect(() => requireTenantRole(ctx({ userRole: "admin", tenant: false }), "member")).toThrow("No tenant selected");
  });

  it("requirePlatformAdmin accepts only platform roles", () => {
    expect(() => requirePlatformAdmin(ctx({ userRole: "user", role: "owner" }))).toThrow("Platform admin access required");
    for (const userRole of ["admin", "manager", "service"] as const) {
      expect(() => requirePlatformAdmin(ctx({ userRole }))).not.toThrow();
    }
  });
});

describe("requireScopeOrTenantAdmin", () => {
  it("accepts API keys with the scope or the wildcard", () => {
    expect(requireScopeOrTenantAdmin(ctx({ method: "api_key", scopes: ["ai:invoke"] }), "ai:invoke").id).toBe("tenant-1");
    expect(requireScopeOrTenantAdmin(ctx({ method: "api_key", scopes: ["*"] }), "workflows:run").id).toBe("tenant-1");
  });

  it("refuses API keys without the scope even if their owner is a tenant admin", () => {
    expect(() =>
      requireScopeOrTenantAdmin(ctx({ method: "api_key", role: "owner", scopes: ["user"] }), "services:invoke"),
    ).toThrow("Missing required scope: services:invoke");
    expect(() =>
      requireScopeOrTenantAdmin(ctx({ method: "service_key", role: "owner", scopes: ["user"] }), "ai:invoke"),
    ).toThrow("Missing required scope: ai:invoke");
  });

  it("accepts dashboard sessions of tenant admins and owners", () => {
    expect(requireScopeOrTenantAdmin(ctx({ role: "admin" }), "ai:invoke").id).toBe("tenant-1");
    expect(requireScopeOrTenantAdmin(ctx({ role: "owner" }), "ai:invoke").id).toBe("tenant-1");
  });

  it("refuses dashboard sessions of plain members, but not platform admins", () => {
    expect(() => requireScopeOrTenantAdmin(ctx({ role: "member" }), "ai:invoke")).toThrow("Tenant admin role required");
    expect(requireScopeOrTenantAdmin(ctx({ role: "member", userRole: "admin" }), "ai:invoke").id).toBe("tenant-1");
  });

  it("checks the tenant before the scope", () => {
    expect(() => requireScopeOrTenantAdmin(ctx({ method: "api_key", scopes: ["*"], tenant: false }), "ai:invoke")).toThrow(
      "No tenant selected",
    );
  });
});

describe("domain and slug helpers", () => {
  it("normalizeDomain trims, lowercases and drops one trailing dot", () => {
    expect(normalizeDomain("  Mail.ACME.test.  ")).toBe("mail.acme.test");
    expect(normalizeDomain("acme.test")).toBe("acme.test");
    expect(normalizeDomain("acme.test..")).toBe("acme.test.");
    expect(normalizeDomain("")).toBe("");
  });

  it("builds the DNS verification record", () => {
    expect(verificationRecordName("acme.test")).toBe("_rinci-hub.acme.test");
    expect(verificationRecordValue("tok123")).toBe("rinci-hub-verify=tok123");
  });

  // Regression test (fixed): slugify (src/modules/tenants/policy.ts) lowercases and NFKD-normalizes,
  // then replaces every non [a-z0-9] run with "-", so the combining accents that
  // NFKD splits off become hyphens inside words: "Société" -> "socie-te",
  // "Müller" -> "mu-ller". The diacritics should be removed (e.g. strip
  // /[\u0300-\u036f]/g after normalizing) before replacing symbols.
  it("slugify drops accents instead of splitting words on them", () => {
    expect(slugify("Café Société")).toBe("cafe-societe");
    expect(slugify("Müller GmbH")).toBe("muller-gmbh");
  });

  it("slugify strips symbols, caps length and never ends with a hyphen", () => {
    expect(slugify("Café")).toBe("cafe");
    expect(slugify("!!!")).toBe("");
    const long = slugify(`${"a".repeat(47)} bbb`);
    expect(long.length).toBeLessThanOrEqual(48);
    expect(long.endsWith("-")).toBe(false);
    expect(SLUG_PATTERN.test(long)).toBe(true);
    expect(SLUG_PATTERN.test(slugify("Acme Corp"))).toBe(true);
  });

  it("explicit settings win over the defaults for every tenant", () => {
    expect(effectiveSettings(DEFAULT_TENANT_ID, { allowPlatformAi: false }).allowPlatformAi).toBe(false);
    expect(effectiveSettings("tenant-1", { allowPlatformAi: true }).allowPlatformAi).toBe(true);
    expect(effectiveSettings(DEFAULT_TENANT_ID, {}).allowPlatformAi).toBe(true);
    expect(effectiveSettings("tenant-1", { emailsPerMinute: 5 })).toMatchObject({ ...NEW_TENANT_SETTINGS, emailsPerMinute: 5 });
  });
});
