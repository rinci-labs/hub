/**
 * Sign-in settings: env defaults, merging stored overrides, what is effective
 * once missing integrations are taken into account, and the identity routes
 * for two-factor sign-in. Pure functions; env is set per test and restored.
 */
import "./support/eden-env";
import { afterAll, afterEach, describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { parseEnv } from "../src/config/env.shared";
import { AUTH_BASE_PATH, isIdentityRoute } from "../src/libs/auth";
import {
  AuthSettingsPatchSchema,
  AuthSettingsSchema,
  authIntegrations,
  defaultAuthSettings,
  effectiveAuthSettings,
  emailDomainAllowed,
  mergeAuthSettings,
  signInMethodProblem,
  type AuthSettings,
} from "../src/modules/settings/auth-settings";

const AUTH_ENV_KEYS = [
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
/** Set the given variables and clear every other sign-in variable. */
function useEnv(vars: Partial<Record<(typeof AUTH_ENV_KEYS)[number], string>> = {}) {
  for (const key of AUTH_ENV_KEYS) {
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

afterEach(() => restoreEnv());
afterAll(() => restoreEnv());

const base = { SERVICE_KEY: "change-this-to-a-long-random-secret" };

describe("sign-in env variables", () => {
  it("default to email + password on, verification on, two-factor on, first user admin, nothing else", () => {
    const env = parseEnv(base);
    expect(env.AUTH_EMAIL_PASSWORD).toBe(true);
    expect(env.AUTH_DISABLE_SIGNUP).toBe(false);
    expect(env.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(true);
    expect(env.AUTH_ALLOWED_EMAIL_DOMAINS).toEqual([]);
    expect(env.AUTH_BLOCK_LEAKED_PASSWORDS).toBe(false);
    expect(env.AUTH_ALLOW_TWO_FACTOR).toBe(true);
    expect(env.AUTH_FIRST_USER_ADMIN).toBe(true);
    expect(env.TURNSTILE_SITE_KEY).toBeUndefined();
    expect(env.TURNSTILE_SECRET_KEY).toBeUndefined();
  });

  it("parse the booleans strictly, so an explicit 'false' turns an option off", () => {
    const env = parseEnv({
      ...base,
      AUTH_EMAIL_PASSWORD: "false",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "0",
      AUTH_BLOCK_LEAKED_PASSWORDS: "yes",
      AUTH_ALLOW_TWO_FACTOR: "off",
      AUTH_FIRST_USER_ADMIN: "no",
    });
    expect(env.AUTH_EMAIL_PASSWORD).toBe(false);
    expect(env.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(false);
    expect(env.AUTH_BLOCK_LEAKED_PASSWORDS).toBe(true);
    expect(env.AUTH_ALLOW_TWO_FACTOR).toBe(false);
    expect(env.AUTH_FIRST_USER_ADMIN).toBe(false);
    for (const key of ["AUTH_EMAIL_PASSWORD", "AUTH_ALLOW_TWO_FACTOR", "AUTH_FIRST_USER_ADMIN"]) {
      expect(() => parseEnv({ ...base, [key]: "sometimes" })).toThrow(/Expected a boolean/);
    }
  });

  it("split the allowed domains on commas, trimmed and lower-cased, dropping blanks", () => {
    expect(parseEnv({ ...base, AUTH_ALLOWED_EMAIL_DOMAINS: " Acme.COM, ,acme.dev ,," }).AUTH_ALLOWED_EMAIL_DOMAINS).toEqual([
      "acme.com",
      "acme.dev",
    ]);
    expect(parseEnv({ ...base, AUTH_ALLOWED_EMAIL_DOMAINS: "" }).AUTH_ALLOWED_EMAIL_DOMAINS).toEqual([]);
    expect(parseEnv({ ...base, AUTH_ALLOWED_EMAIL_DOMAINS: " , " }).AUTH_ALLOWED_EMAIL_DOMAINS).toEqual([]);
  });

  it("read the Turnstile keys and refuse empty ones", () => {
    expect(parseEnv({ ...base, TURNSTILE_SITE_KEY: "s", TURNSTILE_SECRET_KEY: "k" })).toMatchObject({
      TURNSTILE_SITE_KEY: "s",
      TURNSTILE_SECRET_KEY: "k",
    });
    expect(() => parseEnv({ ...base, TURNSTILE_SITE_KEY: "" })).toThrow();
    expect(() => parseEnv({ ...base, TURNSTILE_SECRET_KEY: "" })).toThrow();
  });
});

describe("defaultAuthSettings", () => {
  it("follows the env variables", () => {
    useEnv({
      AUTH_EMAIL_PASSWORD: "false",
      AUTH_DISABLE_SIGNUP: "true",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      AUTH_ALLOWED_EMAIL_DOMAINS: "Acme.com",
      AUTH_BLOCK_LEAKED_PASSWORDS: "true",
      AUTH_ALLOW_TWO_FACTOR: "false",
      AUTH_KEY_SIGN_IN: "false",
    });
    expect(defaultAuthSettings()).toEqual({
      emailPassword: false,
      signUp: false,
      google: true,
      github: true,
      requireEmailVerification: false,
      allowedEmailDomains: ["acme.com"],
      blockLeakedPasswords: true,
      turnstile: false,
      twoFactor: false,
      keySignIn: false,
    });
  });

  it("turns Turnstile on by default only when both keys are set", () => {
    useEnv({ TURNSTILE_SITE_KEY: "site-key" });
    expect(defaultAuthSettings().turnstile).toBe(false);
    useEnv({ TURNSTILE_SECRET_KEY: "turnstile-secret" });
    expect(defaultAuthSettings().turnstile).toBe(false);
    useEnv({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "turnstile-secret" });
    expect(defaultAuthSettings().turnstile).toBe(true);
  });

  it("is valid under the settings schema", () => {
    useEnv();
    expect(AuthSettingsSchema.safeParse(defaultAuthSettings()).success).toBe(true);
  });
});

describe("authIntegrations", () => {
  it("counts a provider as configured only with both its id and secret", () => {
    useEnv();
    expect(authIntegrations()).toEqual({ google: false, github: false, turnstile: false });
    useEnv({ GOOGLE_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" });
    expect(authIntegrations()).toEqual({ google: false, github: false, turnstile: false });
    useEnv(ALL_INTEGRATIONS);
    expect(authIntegrations()).toEqual({ google: true, github: true, turnstile: true });
  });
});

describe("mergeAuthSettings", () => {
  it("returns the env defaults when nothing is stored", () => {
    useEnv();
    expect(mergeAuthSettings(undefined)).toEqual(defaultAuthSettings());
    expect(mergeAuthSettings(null)).toEqual(defaultAuthSettings());
    expect(mergeAuthSettings({})).toEqual(defaultAuthSettings());
  });

  it("lets stored values win over the env defaults", () => {
    useEnv({ AUTH_EMAIL_PASSWORD: "true", AUTH_ALLOW_TWO_FACTOR: "true" });
    const merged = mergeAuthSettings({ emailPassword: false, twoFactor: false, allowedEmailDomains: ["acme.com"] });
    expect(merged).toEqual({ ...defaultAuthSettings(), emailPassword: false, twoFactor: false, allowedEmailDomains: ["acme.com"] });
  });

  it("normalises stored domains", () => {
    useEnv();
    expect(mergeAuthSettings({ allowedEmailDomains: ["  ACME.com "] }).allowedEmailDomains).toEqual(["acme.com"]);
  });

  it("ignores each invalid or unknown field on its own and keeps the valid ones", () => {
    useEnv();
    const defaults = defaultAuthSettings();
    const merged = mergeAuthSettings({
      emailPassword: false,
      signUp: "nope",
      github: false,
      allowedEmailDomains: ["acme.com", "not a domain"],
      twoFactor: 1,
      somethingElse: true,
    });
    expect(merged).toEqual({ ...defaults, emailPassword: false, github: false });
    expect(merged).not.toHaveProperty("somethingElse");
  });

  it("falls back to the defaults for values that are not objects", () => {
    useEnv();
    for (const stored of ["auth", 42, true, ["emailPassword"]]) {
      expect(mergeAuthSettings(stored)).toEqual(defaultAuthSettings());
    }
  });

  it("refuses more than 50 domains as a whole field", () => {
    useEnv({ AUTH_ALLOWED_EMAIL_DOMAINS: "acme.com" });
    const many = Array.from({ length: 51 }, (_, i) => `d${i}.test`);
    expect(mergeAuthSettings({ allowedEmailDomains: many }).allowedEmailDomains).toEqual(["acme.com"]);
  });
});

describe("AuthSettingsPatchSchema", () => {
  it("accepts any subset and refuses unknown fields and bad domains", () => {
    expect(AuthSettingsPatchSchema.safeParse({}).success).toBe(true);
    expect(AuthSettingsPatchSchema.safeParse({ signUp: false }).success).toBe(true);
    expect(AuthSettingsPatchSchema.safeParse({ signup: false }).success).toBe(false);
    for (const domain of ["localhost", "-acme.com", "acme..com", "acme.com/", "@acme.com", "a b.com", ""]) {
      expect(AuthSettingsPatchSchema.safeParse({ allowedEmailDomains: [domain] }).success).toBe(false);
    }
    expect(AuthSettingsPatchSchema.parse({ allowedEmailDomains: [" Mail.Acme.COM "] })).toEqual({
      allowedEmailDomains: ["mail.acme.com"],
    });
  });
});

const allOn: AuthSettings = {
  emailPassword: true,
  signUp: true,
  google: true,
  github: true,
  requireEmailVerification: true,
  allowedEmailDomains: [],
  blockLeakedPasswords: false,
  turnstile: true,
  twoFactor: true,
};

describe("effectiveAuthSettings", () => {
  it("switches Google, GitHub and Turnstile off when their keys are missing", () => {
    useEnv();
    expect(effectiveAuthSettings(allOn)).toEqual({ ...allOn, google: false, github: false, turnstile: false });
  });

  it("keeps them as stored when their keys are set", () => {
    useEnv(ALL_INTEGRATIONS);
    expect(effectiveAuthSettings(allOn)).toEqual(allOn);
    const off = { ...allOn, google: false, github: false, turnstile: false };
    expect(effectiveAuthSettings(off)).toEqual(off);
  });

  it("handles each integration separately", () => {
    useEnv({ GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" });
    expect(effectiveAuthSettings(allOn)).toMatchObject({ google: false, github: true, turnstile: false });
  });

  it("forces email verification on with a domain allowlist or closed sign-up", () => {
    useEnv();
    const relaxed = { ...allOn, requireEmailVerification: false };
    expect(effectiveAuthSettings(relaxed).requireEmailVerification).toBe(false);
    expect(effectiveAuthSettings({ ...relaxed, allowedEmailDomains: ["acme.com"] }).requireEmailVerification).toBe(true);
    expect(effectiveAuthSettings({ ...relaxed, signUp: false }).requireEmailVerification).toBe(true);
  });

  it("does not change the other settings", () => {
    useEnv();
    const settings = { ...allOn, emailPassword: false, signUp: false, allowedEmailDomains: ["acme.com"] };
    expect(effectiveAuthSettings(settings)).toMatchObject({ emailPassword: false, signUp: false, allowedEmailDomains: ["acme.com"] });
  });
});

describe("signInMethodProblem", () => {
  const none = { ...allOn, emailPassword: false, google: false, github: false };

  it("is fine while email and password is on", () => {
    useEnv();
    expect(signInMethodProblem({ ...none, emailPassword: true })).toBeNull();
  });

  it("refuses turning every method off", () => {
    useEnv(ALL_INTEGRATIONS);
    expect(signInMethodProblem(none)).toMatch(/at least one sign-in method/);
  });

  it("counts a social provider only when it is configured", () => {
    useEnv();
    expect(signInMethodProblem({ ...none, google: true, github: true })).toMatch(/at least one sign-in method/);
    useEnv({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" });
    expect(signInMethodProblem({ ...none, google: true })).toBeNull();
    expect(signInMethodProblem({ ...none, github: true })).toMatch(/at least one sign-in method/);
  });
});

describe("emailDomainAllowed", () => {
  it("allows every address when the list is empty", () => {
    expect(emailDomainAllowed("anyone@anywhere.example", [])).toBe(true);
  });

  it("allows the listed domains and their subdomains", () => {
    expect(emailDomainAllowed("a@acme.com", ["acme.com"])).toBe(true);
    expect(emailDomainAllowed("a@mail.acme.com", ["acme.com"])).toBe(true);
    expect(emailDomainAllowed("a@deep.mail.acme.com", ["acme.com"])).toBe(true);
    expect(emailDomainAllowed("a@acme.dev", ["acme.com", "acme.dev"])).toBe(true);
  });

  it("ignores case and surrounding spaces in the address", () => {
    expect(emailDomainAllowed("  A@ACME.Com ", ["acme.com"])).toBe(true);
    expect(emailDomainAllowed("a@Mail.ACME.com", ["acme.com"])).toBe(true);
  });

  it("refuses other domains, including lookalikes", () => {
    expect(emailDomainAllowed("a@evilacme.com", ["acme.com"])).toBe(false);
    expect(emailDomainAllowed("a@acme.com.evil.test", ["acme.com"])).toBe(false);
    expect(emailDomainAllowed("a@acme.co", ["acme.com"])).toBe(false);
    expect(emailDomainAllowed("a@com", ["acme.com"])).toBe(false);
    expect(emailDomainAllowed("not-an-email", ["acme.com"])).toBe(false);
  });

  it("uses the part after the last @", () => {
    expect(emailDomainAllowed("a@acme.com@evil.test", ["acme.com"])).toBe(false);
  });
});

describe("isIdentityRoute: two-factor", () => {
  const route = (path: string) => `${AUTH_BASE_PATH}${path}`;

  it("exposes enrolling, disabling and verifying two-factor sign-in", () => {
    for (const path of [
      "/two-factor/enable",
      "/two-factor/disable",
      "/two-factor/get-totp-uri",
      "/two-factor/verify-totp",
      "/two-factor/verify-backup-code",
      "/two-factor/generate-backup-codes",
    ]) {
      expect(isIdentityRoute(route(path))).toBe(true);
    }
  });

  it("hides the other two-factor paths and lookalikes", () => {
    for (const path of [
      "/two-factor/send-otp",
      "/two-factor/verify-otp",
      "/two-factor/view-backup-codes",
      "/two-factor",
      "/two-factor/",
      "/two-factor/enable/extra",
      "/two-factor/Enable",
      "/two-factor/enable/../../api-key/create",
      "/two-factorx/enable",
    ]) {
      expect(isIdentityRoute(route(path))).toBe(false);
    }
    expect(isIdentityRoute("/two-factor/enable")).toBe(false);
  });
});
