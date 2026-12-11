import { env } from "../../config/env";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { requirePlatformAdmin } from "../tenants/policy";
import {
  authIntegrations,
  defaultAuthSettings,
  effectiveAuthSettings,
  emailDomainAllowed,
  mergeAuthSettings,
  signInMethodProblem,
  type AuthSettingsPatch,
} from "./auth-settings";
import { AuthSettingsStore } from "./store";
import { resolveTurnstileKeys } from "./turnstile-keys";

/**
 * Sign-in settings protect the whole install: only a signed-in platform admin
 * or the service key may read or change them, never an API key (a leaked key
 * must not be able to open sign-up).
 */
export function requireAdminSession(
  auth: AuthContext,
  message = "Sign-in settings need a signed-in admin, not an API key",
): void {
  if (auth.method !== "session" && auth.method !== "service_key") {
    throw ErrorResponses.forbidden(message);
  }
  requirePlatformAdmin(auth);
}

/**
 * For accounts created by the hub's own endpoints (adding a member, issuing
 * a key for a new user): the domain allowlist and the reserved system
 * address apply there too. Closed sign-up does not: an admin adding someone
 * is an invitation.
 */
export function assertNewAccountEmailAllowed(email: string): void {
  if (email.trim().toLowerCase() === env.AUTH_SYSTEM_EMAIL.toLowerCase()) {
    throw ErrorResponses.forbidden("This email address is reserved");
  }
  const settings = effectiveAuthSettings(AuthSettingsStore.current());
  if (!emailDomainAllowed(email, settings.allowedEmailDomains)) {
    throw ErrorResponses.forbidden("Accounts for this email domain are not allowed here");
  }
}

/** Once an install has an account it never goes back to "needs setup". */
let hasAccounts = false;

async function needsSetup(): Promise<boolean> {
  if (hasAccounts) return false;
  // Also tells Better Auth to keep email sign-up open for the first account.
  const { refreshSetupState } = await import("../../libs/auth");
  hasAccounts = !(await refreshSetupState());
  return !hasAccounts;
}

export function resetSetupStateForTests(): void {
  hasAccounts = false;
}

export const AuthSettingsService = {
  /**
   * What the sign-in page needs, for anyone: which methods to show, whether
   * sign-up is open, the Turnstile site key (public by design), and whether
   * this is a fresh install waiting for its first (admin) account.
   */
  async publicConfig() {
    const settings = effectiveAuthSettings(AuthSettingsStore.current());
    const setup = await needsSetup();
    return {
      appName: env.APP_NAME,
      methods: {
        emailPassword: settings.emailPassword || setup,
        google: settings.google,
        github: settings.github,
      },
      signUp: settings.signUp || setup,
      needsSetup: setup,
      firstUserBecomesAdmin: setup && env.AUTH_FIRST_USER_ADMIN,
      requireEmailVerification: settings.requireEmailVerification,
      allowedEmailDomains: settings.allowedEmailDomains,
      twoFactor: settings.twoFactor,
      keySignIn: settings.keySignIn,
      turnstileSiteKey: settings.turnstile ? (resolveTurnstileKeys()?.siteKey ?? null) : null,
    };
  },

  view() {
    const settings = AuthSettingsStore.current();
    return {
      settings,
      effective: effectiveAuthSettings(settings),
      integrations: authIntegrations(),
      defaults: defaultAuthSettings(),
    };
  },

  get(auth: AuthContext) {
    requireAdminSession(auth);
    return AuthSettingsService.view();
  },

  async update(auth: AuthContext, patch: AuthSettingsPatch) {
    requireAdminSession(auth);
    const overrides = { ...(await AuthSettingsStore.storedOverrides()), ...patch };
    const problem = signInMethodProblem(mergeAuthSettings(overrides));
    if (problem) throw ErrorResponses.validationError(problem);
    await AuthSettingsStore.save(overrides, auth.user.id ?? null);
    logger.info({ action: "auth_settings_updated", fields: Object.keys(patch), userId: auth.user.id }, "Sign-in settings changed");
    await AuthRepository.safe(
      AuthRepository.recordLog({
        level: "info",
        message: "platform.auth_settings_updated",
        userId: auth.user.id,
        metadata: { fields: Object.keys(patch), method: auth.method, changes: patch },
      }),
      undefined,
    );
    return AuthSettingsService.view();
  },
};
