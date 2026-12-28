import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { captcha, haveIBeenPwned, organization, twoFactor } from "better-auth/plugins";
import { and, count, eq, gt, ne, sql } from "drizzle-orm";
import { env } from "../config/env";
import { getDatabase } from "../db/client";
import * as dbSchema from "../db/schema";
import { DEFAULT_TENANT_ID, tenantInvitations, tenantMembers, users } from "../db/schema";
import {
  effectiveAuthSettings,
  emailDomainAllowed,
  type EffectiveAuthSettings,
} from "../modules/settings/auth-settings";
import { AuthSettingsStore } from "../modules/settings/store";
import { resolveTurnstileKeys, turnstileKeysFingerprint } from "../modules/settings/turnstile-keys";
import { type AuthEmail, renderAuthEmail } from "./auth-emails";
import { logger } from "./logger";

/**
 * Better Auth: sign-in (email + password, Google, GitHub), sessions,
 * organizations (= hub tenants) and API-key verification.
 *
 * It runs on the hub's own tables: `users`, `tenants`, `tenant_members` and
 * `api_keys` are mapped onto Better Auth's user / organization / member /
 * apikey models, so tenancy data and existing keys carry over unchanged.
 *
 * Only identity routes are reachable over HTTP (see IDENTITY_ROUTES). Tenants,
 * members and API keys are managed through the hub's own endpoints, which
 * apply the hub's rules (platform-only settings, scopes, last owner, ...).
 */
export const AUTH_BASE_PATH = "/api/identity";

async function sendAuthEmail(to: string, email: AuthEmail): Promise<void> {
  try {
    const { EmailService } = await import("../modules/email/service");
    await EmailService.send({ to, ...renderAuthEmail(env.APP_NAME, email) });
  } catch (error) {
    logger.error({ err: error, subject: email.subject }, "Failed to queue auth email");
  }
}

function dashboardUrl(path: string): string {
  return `${env.DASHBOARD_URL.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

function socialProviders(settings: EffectiveAuthSettings) {
  const providers: Record<string, { clientId: string; clientSecret: string; prompt?: "select_account" }> = {};
  if (settings.google && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      prompt: "select_account",
    };
  }
  if (settings.github && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    providers.github = { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET };
  }
  return providers;
}

/** People who can sign in; the system user behind the service key does not count. */
/**
 * True until the install has its first account. While true, email and
 * password sign-up stays available whatever the settings say, so a fresh
 * install can always create its admin. Refreshed at startup and on each
 * settings load; cleared as soon as an account exists.
 */
let setupPending = false;

export function isSetupPending(): boolean {
  return setupPending;
}

export async function refreshSetupState(): Promise<boolean> {
  const db = getDatabase();
  if (!db) return setupPending;
  setupPending = (await countHumanUsers()) === 0;
  return setupPending;
}

export async function countHumanUsers(): Promise<number> {
  const db = getDatabase();
  if (!db) return 0;
  const [row] = await db.select({ value: count() }).from(users).where(ne(users.role, "service"));
  return Number(row?.value ?? 0);
}

async function hasPendingInvitation(email: string): Promise<boolean> {
  const db = getDatabase();
  if (!db) return false;
  const [row] = await db
    .select({ id: tenantInvitations.id })
    .from(tenantInvitations)
    .where(
      and(
        eq(sql`lower(${tenantInvitations.email})`, email.trim().toLowerCase()),
        eq(tenantInvitations.status, "pending"),
        gt(tenantInvitations.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Runs before Better Auth creates any account (email sign-up or a first
 * social sign-in), so the same rules hold for every way in. Each refusal needs
 * a code: without one, Better Auth answers a social sign-in with bare JSON
 * instead of going back to the sign-in page.
 */
export async function assertAccountMayBeCreated(
  email: string,
  settings: EffectiveAuthSettings,
  options: { emailVerifiedByProvider?: boolean } = {},
): Promise<void> {
  // Until the stored settings are known, refuse rather than fall back to the
  // env defaults (which may be more open than what the admin chose).
  if (!AuthSettingsStore.isLoaded()) {
    throw new APIError("SERVICE_UNAVAILABLE", { code: "SIGN_UP_UNAVAILABLE", message: "Sign-up is not available yet. Try again shortly." });
  }
  // The service key's system user is looked up by this address.
  if (email.trim().toLowerCase() === env.AUTH_SYSTEM_EMAIL.toLowerCase()) {
    throw new APIError("FORBIDDEN", { code: "EMAIL_RESERVED", message: "This email address is reserved" });
  }
  // A Google or GitHub address the provider has not verified proves nothing,
  // so it may not pass a domain allowlist or an invitation.
  const restricted = settings.allowedEmailDomains.length > 0 || !settings.signUp;
  if (options.emailVerifiedByProvider === false && restricted) {
    throw new APIError("FORBIDDEN", {
      code: "PROVIDER_EMAIL_NOT_VERIFIED",
      message: "Verify this email address with your sign-in provider first",
    });
  }
  if (!emailDomainAllowed(email, settings.allowedEmailDomains)) {
    throw new APIError("FORBIDDEN", {
      code: "EMAIL_DOMAIN_NOT_ALLOWED",
      message: "Accounts for this email domain are not allowed here",
    });
  }
  if (settings.signUp) return;
  // The very first account is always allowed, so a fresh install can be set up.
  if ((await countHumanUsers()) === 0) return;
  if (await hasPendingInvitation(email)) return;
  throw new APIError("FORBIDDEN", { code: "SIGN_UP_CLOSED", message: "Sign-up is closed. Ask an admin for an invitation." });
}

async function isEmailVerified(userId: string): Promise<boolean> {
  const db = getDatabase();
  if (!db) return false;
  const [row] = await db.select({ verified: users.emailVerified }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.verified === true;
}

/** On a fresh install the first account becomes platform admin (AUTH_FIRST_USER_ADMIN). */
export async function promoteFirstUser(userId: string): Promise<boolean> {
  setupPending = false;
  if (!env.AUTH_FIRST_USER_ADMIN) return false;
  const db = getDatabase();
  if (!db || (await countHumanUsers()) !== 1) return false;
  // The operator creating the install is trusted with their own address.
  const updated = await db
    .update(users)
    .set({ role: "admin", emailVerified: true, updatedAt: new Date() })
    .where(and(eq(users.id, userId), ne(users.role, "service")))
    .returning({ id: users.id });
  if (updated.length === 0) return false;
  // Like promote-admin: the first admin also owns the default tenant.
  await db
    .insert(tenantMembers)
    .values({ tenantId: DEFAULT_TENANT_ID, userId, role: "owner" })
    .onConflictDoUpdate({ target: [tenantMembers.tenantId, tenantMembers.userId], set: { role: "owner" } })
    .catch((error: unknown) => logger.warn({ err: error, userId }, "Could not add the first admin to the default tenant"));
  logger.info({ userId }, "First account created: made platform admin and default tenant owner");
  return true;
}

function createAuth(settings: EffectiveAuthSettings) {
  const db = getDatabase();
  if (!db) throw new Error("Better Auth needs DATABASE_URL");
  if (env.NODE_ENV === "production" && !env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET must be set in production");
  }

  // Env keys first, then the widget the Cloudflare setup wizard created.
  const turnstileSecret = resolveTurnstileKeys()?.secretKey;

  return betterAuth({
    appName: env.APP_NAME,
    baseURL: env.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: env.AUTH_TRUSTED_ORIGINS,
    database: drizzleAdapter(db, { provider: "pg", schema: dbSchema }),
    advanced: {
      database: { generateId: "uuid" },
      useSecureCookies: env.NODE_ENV === "production",
      ...(env.AUTH_COOKIE_DOMAIN
        ? { crossSubDomainCookies: { enabled: true, domain: env.AUTH_COOKIE_DOMAIN } }
        : {}),
    },
    user: {
      modelName: "users",
      // `role`, `status` and `last_seen_at` stay hub-managed: not settable through Better Auth.
    },
    session: {
      modelName: "authSessions",
      // Signed cookie cache: most requests skip the session query (5 min max staleness).
      cookieCache: { enabled: true, maxAge: 300 },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Checked here as well as in databaseHooks: with email verification on,
        // Better Auth answers a refusal inside its sign-up handler with a
        // generic success (to hide whether an address exists), so the person
        // would never learn that sign-up is closed or their domain is not allowed.
        if (ctx.path === "/sign-up/email") {
          const email = (ctx.body as { email?: unknown } | undefined)?.email;
          if (typeof email === "string") await assertAccountMayBeCreated(email, settings);
        }
        if (ctx.path === "/two-factor/enable" && !settings.twoFactor) {
          throw new APIError("FORBIDDEN", { message: "Two-factor sign-in is turned off on this install" });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            const path = (context as { path?: string } | null | undefined)?.path ?? "";
            const viaProvider = path.startsWith("/callback/") || path === "/sign-in/social";
            await assertAccountMayBeCreated(
              user.email,
              settings,
              viaProvider ? { emailVerifiedByProvider: Boolean(user.emailVerified) } : {},
            );
            return { data: user };
          },
          after: async (user) => {
            await promoteFirstUser(user.id);
          },
        },
      },
      session: {
        create: {
          // A new session is a sign-in: record it like the other auth events.
          after: async (session) => {
            const { AuthRepository } = await import("../modules/auth/repository");
            await AuthRepository.safe(
              AuthRepository.recordAuthEvent({
                userId: session.userId,
                type: "login",
                method: "session",
                ip: session.ipAddress ?? null,
                userAgent: session.userAgent ?? null,
              }),
              undefined,
            );
          },
        },
      },
    },
    account: {
      modelName: "authAccounts",
      // No trustedProviders: Better Auth then links a Google or GitHub sign-in
      // to an existing account only when the provider has verified the email.
      accountLinking: { enabled: true },
    },
    verification: { modelName: "authVerifications" },
    emailAndPassword: {
      enabled: settings.emailPassword || setupPending,
      // Sign-up rules (closed sign-up, invitations, first account, domains)
      // are enforced in databaseHooks.user.create for every way in.
      disableSignUp: false,
      requireEmailVerification: settings.requireEmailVerification,
      minPasswordLength: 10,
      // Not awaited, as Better Auth recommends: response timing must not reveal whether a user exists.
      sendResetPassword: async ({ user, url }) => {
        void sendAuthEmail(user.email, {
          subject: `Reset your ${env.APP_NAME} password`,
          preview: "The link works once, for an hour.",
          heading: "Choose a new password",
          paragraphs: [`Someone asked to reset the password of your ${env.APP_NAME} account. If that was you, choose a new one.`],
          action: { label: "Choose a new password", url },
          note: "The link works once, for an hour. Not you? Ignore this email, and your password stays the same.",
        });
      },
    },
    emailVerification: {
      sendOnSignUp: settings.requireEmailVerification,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        // The first account is verified when it is promoted to admin.
        if (await isEmailVerified(user.id)) return;
        void sendAuthEmail(user.email, {
          subject: `Verify your ${env.APP_NAME} email`,
          preview: "One step left to finish your account.",
          heading: "Confirm your email",
          paragraphs: [`Confirm that ${user.email} is yours to finish your ${env.APP_NAME} account.`],
          action: { label: "Confirm email", url },
          note: "The link works for an hour. Didn't create an account? Ignore this email.",
        });
      },
    },
    socialProviders: socialProviders(settings),
    plugins: [
      // Always loaded, so people who turned 2FA on keep it even if new
      // sign-ups to 2FA are switched off (settings.twoFactor).
      twoFactor({
        issuer: env.APP_NAME,
        schema: {
          user: { fields: { twoFactorEnabled: "twoFactorEnabled" } },
          twoFactor: { modelName: "authTwoFactors" },
        },
      }),
      ...(settings.turnstile && turnstileSecret
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: turnstileSecret,
              endpoints: ["/sign-up/email", "/sign-in/email", "/request-password-reset"],
            }),
          ]
        : []),
      ...(settings.blockLeakedPasswords
        ? [
            haveIBeenPwned({
              customPasswordCompromisedMessage:
                "This password appears in a known data breach. Choose a different one.",
            }),
          ]
        : []),
      organization({
        // Tenants are created through POST /api/tenants (limits, platform-only settings).
        allowUserToCreateOrganization: false,
        creatorRole: "owner",
        invitationExpiresIn: 7 * 24 * 3600,
        sendInvitationEmail: async ({ id, email, organization: tenant, inviter }) => {
          const from = inviter.user.name || inviter.user.email;
          void sendAuthEmail(email, {
            subject: `You're invited to ${tenant.name} on ${env.APP_NAME}`,
            preview: `${from} invited you.`,
            heading: `Join ${tenant.name}`,
            paragraphs: [`${from} invited you to ${tenant.name}. Sign in or create an account with ${email}.`],
            details: [
              { label: "Invited by", value: inviter.user.name ? `${inviter.user.name} (${inviter.user.email})` : inviter.user.email },
              { label: "Valid for", value: "7 days" },
            ],
            action: { label: "Open invitation", url: dashboardUrl(`#/invite/${id}`) },
            note: "Don't know this person? Ignore this email.",
          });
        },
        schema: {
          session: { fields: { activeOrganizationId: "activeOrganizationId" } },
          organization: { modelName: "tenants" },
          member: { modelName: "tenantMembers", fields: { organizationId: "tenantId" } },
          invitation: { modelName: "tenantInvitations", fields: { organizationId: "tenantId" } },
        },
      }),
      apiKey({
        references: "organization",
        defaultPrefix: "hub_",
        rateLimit: { enabled: false },
        enableMetadata: true,
        schema: {
          apikey: {
            modelName: "apiKeys",
            fields: { referenceId: "tenantId", key: "keyHash", start: "keyPrefix", lastRequest: "lastUsedAt" },
          },
        },
      }),
    ],
  });
}

export type HubAuth = ReturnType<typeof createAuth>;

let instance: HubAuth | undefined;
let instanceKey = "";
let testInstance: HubAuth | undefined;

/**
 * Better Auth for the sign-in settings in effect. Its options are fixed when
 * it is built, so a settings change builds a new instance (sessions live in
 * the database and survive the swap).
 */
export function getAuth(): HubAuth {
  if (testInstance) return testInstance;
  const settings = effectiveAuthSettings(AuthSettingsStore.current());
  // The Turnstile part names the keys in effect without their secret.
  const key = JSON.stringify({ settings, setupPending, turnstile: turnstileKeysFingerprint() });
  if (!instance || key !== instanceKey) {
    instance = createAuth(settings);
    instanceKey = key;
  }
  return instance;
}

/** Tests replace Better Auth with a stub; `undefined` also drops the cached instance. */
export function useAuthForTests(auth: HubAuth | undefined): void {
  testInstance = auth;
  if (!auth) {
    instance = undefined;
    instanceKey = "";
  }
}

/**
 * Better Auth routes exposed over HTTP: sign-up/in/out, social sign-in and
 * callbacks, email verification, password reset, sessions, and accepting or
 * declining a tenant invitation. Everything else (organization and api-key
 * management) is only called from the hub's server code.
 */
const IDENTITY_ROUTES = [
  /^\/sign-up\/email$/,
  /^\/sign-in\/(email|social)$/,
  /^\/sign-out$/,
  /^\/callback\/[a-z]+$/,
  /^\/get-session$/,
  /^\/list-sessions$/,
  /^\/revoke-sessions?$/,
  /^\/revoke-other-sessions$/,
  /^\/verify-email$/,
  /^\/send-verification-email$/,
  /^\/(request-password-reset|reset-password)(\/.*)?$/,
  /^\/change-password$/,
  /^\/update-user$/,
  /^\/list-accounts$/,
  /^\/link-social$/,
  /^\/unlink-account$/,
  /^\/error$/,
  /^\/ok$/,
  /^\/organization\/(get-invitation|accept-invitation|reject-invitation|list-user-invitations)$/,
  /^\/two-factor\/(enable|disable|get-totp-uri|verify-totp|verify-backup-code|generate-backup-codes)$/,
];

export function isIdentityRoute(pathname: string): boolean {
  if (!pathname.startsWith(`${AUTH_BASE_PATH}/`)) return false;
  const route = pathname.slice(AUTH_BASE_PATH.length);
  return IDENTITY_ROUTES.some((pattern) => pattern.test(route));
}
