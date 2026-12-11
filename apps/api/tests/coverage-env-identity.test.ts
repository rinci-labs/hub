import { describe, expect, it } from "bun:test";

import { parseAiProviderOrder, parseEnv } from "../src/config/env.shared";
import { AUTH_BASE_PATH, isIdentityRoute } from "../src/libs/auth";

const base = { SERVICE_KEY: "change-this-to-a-long-random-secret" };

describe("env defaults", () => {
  it("defaults APP_NAME and trims it", () => {
    expect(parseEnv(base).APP_NAME).toBe("Rinci Hub");
    expect(parseEnv({ ...base, APP_NAME: "  Acme Mail  " }).APP_NAME).toBe("Acme Mail");
  });

  it("rejects an APP_NAME that is blank or longer than 60 characters", () => {
    expect(() => parseEnv({ ...base, APP_NAME: "   " })).toThrow();
    expect(() => parseEnv({ ...base, APP_NAME: "x".repeat(61) })).toThrow();
    expect(parseEnv({ ...base, APP_NAME: "x".repeat(60) }).APP_NAME).toHaveLength(60);
  });

  it("defaults the service gateway settings", () => {
    const env = parseEnv(base);
    expect(env.TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE).toBe(120);
    expect(env.SERVICE_REQUEST_TIMEOUT_MS).toBe(120_000);
    expect(env.SERVICE_MAX_BODY_BYTES).toBe(10 * 1024 * 1024);
  });

  it("bounds TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE to positive integers", () => {
    expect(parseEnv({ ...base, TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: "1" }).TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE).toBe(1);
    expect(parseEnv({ ...base, TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: "100000" }).TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE).toBe(100_000);
    for (const value of ["0", "-1", "1.5", "lots"]) {
      expect(() => parseEnv({ ...base, TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE: value })).toThrow();
    }
  });

  it("bounds SERVICE_REQUEST_TIMEOUT_MS to 1s..10min", () => {
    expect(parseEnv({ ...base, SERVICE_REQUEST_TIMEOUT_MS: "1000" }).SERVICE_REQUEST_TIMEOUT_MS).toBe(1000);
    expect(parseEnv({ ...base, SERVICE_REQUEST_TIMEOUT_MS: "600000" }).SERVICE_REQUEST_TIMEOUT_MS).toBe(600_000);
    for (const value of ["999", "600001", "abc"]) {
      expect(() => parseEnv({ ...base, SERVICE_REQUEST_TIMEOUT_MS: value })).toThrow();
    }
  });

  it("bounds SERVICE_MAX_BODY_BYTES to 1 KiB..100 MiB", () => {
    expect(parseEnv({ ...base, SERVICE_MAX_BODY_BYTES: "1024" }).SERVICE_MAX_BODY_BYTES).toBe(1024);
    expect(parseEnv({ ...base, SERVICE_MAX_BODY_BYTES: String(100 * 1024 * 1024) }).SERVICE_MAX_BODY_BYTES).toBe(104_857_600);
    for (const value of ["1023", String(100 * 1024 * 1024 + 1)]) {
      expect(() => parseEnv({ ...base, SERVICE_MAX_BODY_BYTES: value })).toThrow();
    }
  });

  it("defaults the other tenant budgets and accepts a 0 (unlimited) token budget", () => {
    const env = parseEnv(base);
    expect(env.TENANT_DEFAULT_REQUESTS_PER_MINUTE).toBe(600);
    expect(env.TENANT_DEFAULT_EMAILS_PER_MINUTE).toBe(120);
    expect(env.TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE).toBe(60);
    expect(env.TENANT_DEFAULT_AI_TOKENS_PER_DAY).toBe(1_000_000);
    expect(parseEnv({ ...base, TENANT_DEFAULT_AI_TOKENS_PER_DAY: "0" }).TENANT_DEFAULT_AI_TOKENS_PER_DAY).toBe(0);
    expect(() => parseEnv({ ...base, TENANT_DEFAULT_AI_TOKENS_PER_DAY: "-1" })).toThrow();
    expect(() => parseEnv({ ...base, TENANT_DEFAULT_EMAILS_PER_MINUTE: "0" })).toThrow();
  });

  it("requires a 16+ character SERVICE_KEY and 32+ character secrets", () => {
    expect(() => parseEnv({})).toThrow();
    expect(() => parseEnv({ SERVICE_KEY: "short" })).toThrow("SERVICE_KEY must be at least 16 characters");
    expect(() => parseEnv({ ...base, TENANT_SECRET_KEY: "x".repeat(31) })).toThrow("TENANT_SECRET_KEY");
    expect(() => parseEnv({ ...base, BETTER_AUTH_SECRET: "x".repeat(31) })).toThrow("BETTER_AUTH_SECRET");
  });

  it("parses booleans strictly", () => {
    for (const value of ["true", "1", "YES", " on "]) {
      expect(parseEnv({ ...base, AUTH_DISABLE_SIGNUP: value }).AUTH_DISABLE_SIGNUP).toBe(true);
    }
    for (const value of ["false", "0", "no", "off", ""]) {
      expect(parseEnv({ ...base, AUTH_DISABLE_SIGNUP: value }).AUTH_DISABLE_SIGNUP).toBe(false);
    }
    expect(() => parseEnv({ ...base, AUTH_DISABLE_SIGNUP: "maybe" })).toThrow(/Expected a boolean, received .*maybe/);
  });

  it("parses the AI provider order", () => {
    expect(parseEnv(base).AI_PROVIDER_ORDER).toEqual(["anthropic", "openai", "gemini"]);
    expect(parseAiProviderOrder(" Gemini, openai ,gemini ")).toEqual(["gemini", "openai"]);
    expect(() => parseAiProviderOrder("mistral")).toThrow();
    expect(() => parseAiProviderOrder(" , ")).toThrow();
  });

  it("ignores keys that are not part of the schema", () => {
    const env = parseEnv({ ...base, NOT_A_SETTING: "x" }) as unknown as Record<string, unknown>;
    expect(env.NOT_A_SETTING).toBeUndefined();
  });
});

describe("isIdentityRoute", () => {
  const allowed = [
    "/sign-up/email",
    "/sign-in/email",
    "/sign-in/social",
    "/sign-out",
    "/callback/google",
    "/callback/github",
    "/get-session",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
    "/verify-email",
    "/send-verification-email",
    "/request-password-reset",
    "/reset-password",
    "/reset-password/abc123",
    "/change-password",
    "/update-user",
    "/list-accounts",
    "/link-social",
    "/unlink-account",
    "/error",
    "/ok",
    "/organization/get-invitation",
    "/organization/accept-invitation",
    "/organization/reject-invitation",
    "/organization/list-user-invitations",
  ];

  for (const route of allowed) {
    it(`exposes ${route}`, () => {
      expect(isIdentityRoute(`${AUTH_BASE_PATH}${route}`)).toBe(true);
    });
  }

  it("hides organization and API key management", () => {
    for (const route of [
      "/organization/create",
      "/organization/update",
      "/organization/delete",
      "/organization/add-member",
      "/organization/remove-member",
      "/organization/update-member-role",
      "/organization/invite-member",
      "/organization/cancel-invitation",
      "/organization/set-active",
      "/api-key/create",
      "/api-key/list",
      "/api-key/delete",
      "/api-key/verify",
      "/delete-user",
      "/admin/list-users",
    ]) {
      expect(isIdentityRoute(`${AUTH_BASE_PATH}${route}`)).toBe(false);
    }
  });

  it("matches whole paths only", () => {
    for (const route of [
      "/sign-in/email/extra",
      "/sign-in/password",
      "/sign-out/",
      "/callback/google/../../api-key/create",
      "/callback/Google",
      "/callback/",
      "/get-session2",
      "/organization/accept-invitation/x",
      "/sign-up/email?x=1",
    ]) {
      expect(isIdentityRoute(`${AUTH_BASE_PATH}${route}`)).toBe(false);
    }
  });

  it("requires the identity base path", () => {
    expect(isIdentityRoute("/sign-in/email")).toBe(false);
    expect(isIdentityRoute(AUTH_BASE_PATH)).toBe(false);
    expect(isIdentityRoute(`${AUTH_BASE_PATH}/`)).toBe(false);
    expect(isIdentityRoute(`/api/identityx/sign-in/email`)).toBe(false);
    expect(isIdentityRoute(`/other${AUTH_BASE_PATH}/sign-in/email`)).toBe(false);
  });
});
