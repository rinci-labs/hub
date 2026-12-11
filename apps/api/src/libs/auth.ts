import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { env } from "../config/env";
import { getDatabase } from "../db/client";
import * as dbSchema from "../db/schema";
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

async function sendAuthEmail(to: string, subject: string, text: string): Promise<void> {
  try {
    const { EmailService } = await import("../modules/email/service");
    await EmailService.send({ to, subject, body: text });
  } catch (error) {
    logger.error({ err: error, subject }, "Failed to queue auth email");
  }
}

function dashboardUrl(path: string): string {
  return `${env.DASHBOARD_URL.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

function socialProviders() {
  const providers: Record<string, { clientId: string; clientSecret: string; prompt?: "select_account" }> = {};
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      prompt: "select_account",
    };
  }
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    providers.github = { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET };
  }
  return providers;
}

function createAuth() {
  const db = getDatabase();
  if (!db) throw new Error("Better Auth needs DATABASE_URL");
  if (env.NODE_ENV === "production" && !env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET must be set in production");
  }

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
    databaseHooks: {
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
      accountLinking: { enabled: true, trustedProviders: ["google", "github"] },
    },
    verification: { modelName: "authVerifications" },
    emailAndPassword: {
      enabled: true,
      disableSignUp: env.AUTH_DISABLE_SIGNUP,
      requireEmailVerification: true,
      minPasswordLength: 10,
      // Not awaited, as Better Auth recommends: response timing must not reveal whether a user exists.
      sendResetPassword: async ({ user, url }) => {
        void sendAuthEmail(user.email, `Reset your ${env.APP_NAME} password`, `Reset your password: ${url}\n\nIf you didn't ask for this, ignore this email.`);
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        void sendAuthEmail(user.email, `Verify your ${env.APP_NAME} email`, `Confirm your email address: ${url}`);
      },
    },
    socialProviders: socialProviders(),
    plugins: [
      organization({
        // Tenants are created through POST /api/tenants (limits, platform-only settings).
        allowUserToCreateOrganization: false,
        creatorRole: "owner",
        invitationExpiresIn: 7 * 24 * 3600,
        sendInvitationEmail: async ({ id, email, organization: tenant, inviter }) => {
          void sendAuthEmail(
            email,
            `You're invited to ${tenant.name} on ${env.APP_NAME}`,
            `${inviter.user.name || inviter.user.email} invited you to ${tenant.name}.\n\nAccept: ${dashboardUrl(`#/invite/${id}`)}`,
          );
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

export function getAuth(): HubAuth {
  instance ??= createAuth();
  return instance;
}

/** Tests replace Better Auth with a stub. */
export function useAuthForTests(auth: HubAuth | undefined): void {
  instance = auth;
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
];

export function isIdentityRoute(pathname: string): boolean {
  if (!pathname.startsWith(`${AUTH_BASE_PATH}/`)) return false;
  const route = pathname.slice(AUTH_BASE_PATH.length);
  return IDENTITY_ROUTES.some((pattern) => pattern.test(route));
}
