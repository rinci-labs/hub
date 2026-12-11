import { z } from "zod";
import { env } from "../../config/env";
import { resolveTurnstileKeys } from "./turnstile-keys";

/**
 * Sign-in settings for the whole install. Defaults come from the environment
 * (AUTH_* variables); platform admins override them in the dashboard and the
 * overrides are stored in `platform_settings` under the key "auth".
 * OAuth client secrets only ever come from env. Turnstile keys come from env,
 * or else from the widget the Cloudflare setup wizard created (turnstile-keys.ts).
 */
export const AuthSettingsSchema = z
  .object({
    /** Sign in with email and password. */
    emailPassword: z.boolean(),
    /** New accounts may be created by anyone (email or social). Invitations work either way. */
    signUp: z.boolean(),
    /** Google and GitHub sign-in; only effective when the provider is configured in env. */
    google: z.boolean(),
    github: z.boolean(),
    /** New email + password accounts must confirm their address first. */
    requireEmailVerification: z.boolean(),
    /** Only these domains may create accounts; empty means any. */
    allowedEmailDomains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/, "Not a domain name"),
      )
      .max(50),
    /** Refuse passwords that appear in known breaches. */
    blockLeakedPasswords: z.boolean(),
    /** Require a Cloudflare Turnstile check on sign-in, sign-up and password reset. */
    turnstile: z.boolean(),
    /** Users may turn on two-factor sign-in with an authenticator app. */
    twoFactor: z.boolean(),
    /**
     * The dashboard's sign-in page offers "Use an API key or service key".
     * Only hides that form: keys keep working against the API.
     */
    keySignIn: z.boolean(),
  })
  .strict();

export type AuthSettings = z.infer<typeof AuthSettingsSchema>;

export const AuthSettingsPatchSchema = AuthSettingsSchema.partial();
export type AuthSettingsPatch = z.infer<typeof AuthSettingsPatchSchema>;

/** Which optional integrations have their keys configured (env, or wizard-created Turnstile keys). */
export function authIntegrations() {
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    turnstile: resolveTurnstileKeys() !== null,
  };
}

export function defaultAuthSettings(): AuthSettings {
  const integrations = authIntegrations();
  return {
    emailPassword: env.AUTH_EMAIL_PASSWORD,
    signUp: !env.AUTH_DISABLE_SIGNUP,
    google: true,
    github: true,
    requireEmailVerification: env.AUTH_REQUIRE_EMAIL_VERIFICATION,
    allowedEmailDomains: env.AUTH_ALLOWED_EMAIL_DOMAINS,
    blockLeakedPasswords: env.AUTH_BLOCK_LEAKED_PASSWORDS,
    turnstile: integrations.turnstile,
    twoFactor: env.AUTH_ALLOW_TWO_FACTOR,
    keySignIn: env.AUTH_KEY_SIGN_IN,
  };
}

/** Stored overrides on top of the env defaults; unknown or invalid keys are ignored. */
export function mergeAuthSettings(stored: unknown): AuthSettings {
  const base = defaultAuthSettings();
  const parsed = AuthSettingsPatchSchema.safeParse(stored ?? {});
  if (parsed.success) return { ...base, ...parsed.data };
  // Keep each valid field of a partly invalid row.
  const merged: Record<string, unknown> = { ...base };
  if (stored && typeof stored === "object") {
    for (const [key, value] of Object.entries(stored)) {
      const field = AuthSettingsSchema.shape[key as keyof AuthSettings];
      if (field?.safeParse(value).success) merged[key] = field.parse(value);
    }
  }
  return merged as AuthSettings;
}

/**
 * What actually applies, after taking unconfigured integrations into account.
 * Google, GitHub and Turnstile switch off when their keys are missing, whatever
 * the stored setting says.
 */
export function effectiveAuthSettings(settings: AuthSettings) {
  const integrations = authIntegrations();
  return {
    ...settings,
    // With a domain allowlist or closed sign-up, an unverified address would
    // let anyone claim an allowed domain or an invited address.
    requireEmailVerification:
      settings.requireEmailVerification || settings.allowedEmailDomains.length > 0 || !settings.signUp,
    google: settings.google && integrations.google,
    github: settings.github && integrations.github,
    turnstile: settings.turnstile && integrations.turnstile,
  };
}

export type EffectiveAuthSettings = ReturnType<typeof effectiveAuthSettings>;

/**
 * Settings that would leave nobody able to sign in are refused: at least one
 * method must stay on, counting a social provider only when it is configured.
 */
export function signInMethodProblem(settings: AuthSettings): string | null {
  const effective = effectiveAuthSettings(settings);
  if (!effective.emailPassword && !effective.google && !effective.github) {
    return "Keep at least one sign-in method on: email and password, or a configured Google or GitHub app";
  }
  return null;
}

/** Whether an email address may create an account under these settings. */
export function emailDomainAllowed(email: string, allowedDomains: string[]): boolean {
  if (allowedDomains.length === 0) return true;
  const domain = email.trim().toLowerCase().split("@").pop() ?? "";
  return allowedDomains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}
