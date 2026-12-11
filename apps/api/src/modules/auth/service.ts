import { defaultKeyHasher } from "@better-auth/api-key";
import { env } from "../../config/env";
import { getAuth } from "../../libs/auth";
import { requestIdFor, setContext } from "../../libs/context";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { emailDomain, roleAtLeast } from "../tenants/policy";
import { TenantRepository, type DbTenant } from "../tenants/repository";
import { AuthRepository } from "./repository";
import type { AuthModel } from "./schema";
import type { AuthContext, AuthScope, AuthTenant, AuthUser, TenantRole } from "./types";
import { isPlatformAdmin } from "./types";
import { assertNewAccountEmailAllowed } from "../settings/service";

export const TENANT_HEADER = "x-tenant-id";

const API_KEY_PREFIX = "hub_";

function getBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const [scheme, ...rest] = authHeader.trim().split(/\s+/);
    if (scheme?.toLowerCase() === "bearer" && rest.length > 0) {
      return rest.join(" ").trim();
    }
  }
  return null;
}

function getClientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

async function sha256(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function constantEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Better Auth's session lookup. A database or configuration problem is
 * logged and treated as "no session" rather than failing the request.
 */
async function findSession(request: Request) {
  try {
    return await getAuth().api.getSession({ headers: request.headers });
  } catch (error) {
    logger.error({ err: error }, "Session lookup failed");
    return null;
  }
}

/** Better Auth's API-key check (hash lookup, enabled, expiry); returns the key id. */
async function verifyKey(token: string): Promise<string | null> {
  try {
    const result = await getAuth().api.verifyApiKey({ body: { key: token } });
    return result.valid && result.key ? result.key.id : null;
  } catch (error) {
    logger.debug({ err: error }, "API key verification failed");
    return null;
  }
}

function canManageApiKey(auth: AuthContext, userId: string): boolean {
  if (auth.user.id === userId || isPlatformAdmin(auth.user)) return true;
  return Boolean(auth.tenant && roleAtLeast(auth.tenant.role, "admin"));
}

type ApiKeyStatus = AuthModel["apiKeySummary"]["status"];

function apiKeyStatus(
  key: { revokedAt: Date | null; expiresAt: Date | null },
  now = new Date(),
): ApiKeyStatus {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

function isoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/**
 * Scopes the caller may add to a key it edits. `*` needs a platform admin.
 * An API key caller may only hand out scopes it holds itself; signed-in
 * users and the service key act with the user's own rights.
 */
function assertMayGrantScopes(auth: AuthContext, added: AuthScope[]): void {
  if (added.length === 0) return;
  if (added.includes("*") && !isPlatformAdmin(auth.user)) {
    throw ErrorResponses.forbidden("Only platform admins can grant the * scope");
  }
  if (auth.method === "api_key" && !auth.scopes.includes("*")) {
    const missing = added.filter((scope) => !auth.scopes.includes(scope));
    if (missing.length > 0) {
      throw ErrorResponses.forbidden(`Cannot grant scopes this API key does not have: ${missing.join(", ")}`);
    }
  }
}

function toAuthTenant(tenant: DbTenant, role: TenantRole): AuthTenant {
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    role,
    settings: tenant.settings,
  };
}

function assertTenantActive(tenant: DbTenant): void {
  if (tenant.status !== "active") throw ErrorResponses.forbidden("Tenant is suspended");
}

async function findRequestedTenant(request: Request): Promise<DbTenant | null | undefined> {
  const requested = request.headers.get(TENANT_HEADER)?.trim();
  if (!requested) return undefined;
  const tenant = await AuthRepository.safe(TenantRepository.findByIdOrSlug(requested), null);
  if (!tenant) throw ErrorResponses.notFound("Tenant");
  return tenant;
}

/**
 * Pick the tenant for a user-level caller (signed-in session or service key):
 * the x-tenant-id header if given (membership required unless platform
 * admin), otherwise the user's first membership, otherwise — for signed-in users
 * with a verified email — a tenant that has verified the user's email
 * domain (auto-join as member).
 */
async function resolveUserTenant(
  request: Request,
  user: AuthUser,
  emailVerified = false,
): Promise<AuthTenant | null> {
  const requested = await findRequestedTenant(request);
  const platformAdmin = isPlatformAdmin(user);

  if (requested) {
    assertTenantActive(requested);
    if (platformAdmin) return toAuthTenant(requested, "owner");
    const role = await AuthRepository.safe(TenantRepository.getMembership(requested.id, user.id), null);
    if (!role) throw ErrorResponses.forbidden("Not a member of this tenant");
    return toAuthTenant(requested, role);
  }

  if (user.role === "service") {
    const fallback = await AuthRepository.safe(TenantRepository.findDefault(), null);
    return fallback ? toAuthTenant(fallback, "owner") : null;
  }

  const memberships = await AuthRepository.safe(TenantRepository.listForUser(user.id), []);
  const active = memberships.find((row) => row.tenant.status === "active");
  if (active) return toAuthTenant(active.tenant, active.role);

  const domain = emailVerified ? emailDomain(user.email) : undefined;
  if (domain) {
    const claimed = await AuthRepository.safe(TenantRepository.findVerifiedDomain(domain), null);
    if (claimed) {
      const tenant = await AuthRepository.safe(TenantRepository.findById(claimed.tenantId), null);
      if (tenant?.status === "active") {
        await AuthRepository.safe(TenantRepository.addMemberIfAbsent(tenant.id, user.id, "member"), undefined);
        logger.info({ tenantId: tenant.id, userId: user.id, domain }, "User auto-joined tenant by verified domain");
        return toAuthTenant(tenant, "member");
      }
    }
  }

  return null;
}

export class AuthManager {
  static toMeResponse(auth: AuthContext): AuthModel["meResponse"] {
    return {
      user: auth.user,
      auth: {
        method: auth.method,
        provider: auth.provider,
        providerId: auth.providerId ?? null,
        scopes: auth.scopes,
      },
      tenant: auth.tenant
        ? { id: auth.tenant.id, slug: auth.tenant.slug, name: auth.tenant.name, role: auth.tenant.role }
        : null,
      platformAdmin: isPlatformAdmin(auth.user),
    };
  }

  /**
   * The id of the current request. Stable for the whole request: taken from
   * the request context (set when the request starts), else a sanitized
   * x-request-id header, else a fresh id.
   */
  static getRequestId(request: Request): string {
    return requestIdFor(request);
  }

  static getRequestMeta(request: Request) {
    return {
      requestId: this.getRequestId(request),
      ip: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    };
  }

  /**
   * Resolve the caller and the tenant they act on. Returns null when no
   * credential matches (401). Throws an AppError for tenant problems
   * (unknown tenant 404, not a member / suspended 403).
   */
  static async authenticate(request: Request): Promise<AuthContext | null> {
    const auth = await this.resolveCredentials(request);
    if (auth) {
      setContext({ tenantId: auth.tenant?.id, userId: auth.user.id, apiKeyId: auth.apiKeyId });
    }
    return auth;
  }

  private static async resolveCredentials(request: Request): Promise<AuthContext | null> {
    const token = getBearerToken(request);
    const meta = this.getRequestMeta(request);

    if (
      token &&
      constantEqual(await sha256(token), await sha256(env.SERVICE_KEY))
    ) {
      const systemUser = await AuthRepository.safe(
        AuthRepository.upsertUser({
          email: env.AUTH_SYSTEM_EMAIL,
          name: "Rinci Hub Service",
          role: "service",
        }),
        null,
      );

      const user: AuthUser = systemUser
        ? {
            id: systemUser.id,
            email: systemUser.email,
            name: systemUser.name,
            role: systemUser.role,
          }
        : {
            id: "service",
            email: env.AUTH_SYSTEM_EMAIL,
            name: "Rinci Hub Service",
            role: "service",
          };

      return {
        user,
        method: "service_key",
        provider: "internal",
        scopes: ["*"],
        tenant: await resolveUserTenant(request, user),
      };
    }

    const keyId = token ? await verifyKey(token) : null;
    if (keyId) {
      const apiKey = await AuthRepository.safe(AuthRepository.findApiKeyWithOwner(keyId), null);

      if (apiKey) {
        const user: AuthUser = {
          id: apiKey.user.id,
          email: apiKey.user.email,
          name: apiKey.user.name,
          role: apiKey.user.role,
        };

        // A key belongs to exactly one tenant; it cannot be pointed elsewhere.
        const requested = request.headers.get(TENANT_HEADER)?.trim().toLowerCase();
        if (requested && requested !== apiKey.tenant.id && requested !== apiKey.tenant.slug) {
          throw ErrorResponses.forbidden("This API key belongs to a different tenant");
        }
        assertTenantActive(apiKey.tenant);

        const role: TenantRole | null =
          apiKey.memberRole ?? (isPlatformAdmin(user) ? "owner" : null);
        if (!role) {
          // The key owner left the tenant: the key no longer authenticates.
          await this.recordAuthFailure(meta, "api_key", { reason: "not_a_member", apiKeyId: apiKey.id });
          return null;
        }

        return {
          user,
          method: "api_key",
          provider: "internal",
          apiKeyId: apiKey.id,
          scopes: apiKey.scopes as AuthScope[],
          tenant: toAuthTenant(apiKey.tenant, role),
        };
      }
    }

    // Signed-in dashboard users (Better Auth session cookie).
    const session = token ? null : await findSession(request);
    if (session) {
      // Role and status are hub columns Better Auth doesn't manage.
      const dbUser = await AuthRepository.safe(AuthRepository.findUserById(session.user.id), null);
      if (dbUser && dbUser.status === "active") {
        const user: AuthUser = { id: dbUser.id, email: dbUser.email, name: dbUser.name, role: dbUser.role };
        return {
          user,
          method: "session",
          provider: "better-auth",
          providerId: session.session.id,
          scopes: ["user"],
          tenant: await resolveUserTenant(request, user, session.user.emailVerified),
        };
      }
    }

    await this.recordAuthFailure(meta, token ? "api_key" : null);
    return null;
  }

  private static async recordAuthFailure(
    meta: ReturnType<typeof AuthManager.getRequestMeta>,
    method: "api_key" | null,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    logger.warn({ method, ip: meta.ip, ...metadata }, "Authentication failed");
    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        type: "auth_failed",
        method,
        metadata,
        ...meta,
      }),
      undefined,
    );
  }

  /** Platform-level operations (platform provider routing, all tenants). */
  static requirePlatformAdmin(auth: AuthContext): void {
    if (!isPlatformAdmin(auth.user))
      throw ErrorResponses.forbidden("Platform admin access required");
  }

  /** Tenant admin/owner of the current tenant, or a platform admin. */
  static requireManager(auth: AuthContext): AuthTenant {
    const tenant = this.requireTenant(auth);
    if (isPlatformAdmin(auth.user) || roleAtLeast(tenant.role, "admin")) return tenant;
    throw ErrorResponses.forbidden("Manager access required");
  }

  static requireTenant(auth: AuthContext): AuthTenant {
    if (!auth.tenant) {
      throw ErrorResponses.forbidden(
        "No tenant selected. Send an x-tenant-id header or create a tenant first.",
      );
    }
    return auth.tenant;
  }

  static requireScope(auth: AuthContext, scope: AuthScope): void {
    if (auth.scopes.includes("*") || auth.scopes.includes(scope)) return;
    throw ErrorResponses.forbidden(`Missing required scope: ${scope}`);
  }

  static async login(request: Request): Promise<AuthModel["meResponse"]> {
    const auth = await this.authenticate(request);
    if (!auth || (auth.method !== "api_key" && auth.method !== "service_key"))
      throw ErrorResponses.unauthorized();

    return this.toMeResponse(auth);
  }

  /** Add a user to the caller's tenant and issue them an API key. */
  static async register(
    caller: AuthContext,
    input: AuthModel["registerBody"],
  ): Promise<AuthModel["registerResponse"]> {
    const tenant = this.requireManager(caller);
    // Issuing a key for someone who already exists would let a tenant admin
    // act as that user (and as a platform admin, if they are one).
    // Not wrapped in safe(): a failed lookup must not read as "no such user".
    const existing = await TenantRepository.findUserByEmail(input.email);
    if (existing && (isPlatformAdmin(existing) || !isPlatformAdmin(caller.user))) {
      throw ErrorResponses.conflict(
        "This user already exists. Add them as a member; they can create their own API keys.",
      );
    }
    if (!existing) assertNewAccountEmailAllowed(input.email);
    const user = await AuthRepository.safe(
      AuthRepository.upsertUser({
        email: input.email,
        name: input.name,
        role: "user",
      }),
      null,
    );

    if (!user) throw ErrorResponses.serviceUnavailable("Database");

    await AuthRepository.safe(TenantRepository.addMemberIfAbsent(tenant.id, user.id, "member"), undefined);
    const role = (await AuthRepository.safe(TenantRepository.getMembership(tenant.id, user.id), null)) ?? "member";

    const auth: AuthContext = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
      method: "api_key",
      provider: "internal",
      scopes: ["user"],
      tenant: { ...tenant, role },
    };

    const apiKey = await this.createApiKey(auth, {
      name: "Default login key",
      scopes: input.scopes?.length ? input.scopes : ["user", "emails:send"],
    });

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        tenantId: tenant.id,
        userId: user.id,
        type: "login",
        method: "api_key",
        metadata: { reason: "registered", registeredBy: caller.user.id },
      }),
      undefined,
    );

    const me = this.toMeResponse({ ...auth, scopes: apiKey.scopes });
    return { ...me, apiKey };
  }

  /**
   * For POST /api/auth/api-keys: a key can only hand out what it holds
   * itself, so a leaked narrow key cannot mint a broader one. (Internal
   * callers such as register and renew build their own contexts.)
   */
  static assertCallerMayCreateKey(auth: AuthContext, requested: AuthScope[] | undefined): void {
    if (auth.method !== "api_key" || auth.scopes.includes("*")) return;
    const scopes: AuthScope[] = requested?.length ? requested : ["emails:send"];
    const missing = scopes.filter((scope) => !auth.scopes.includes(scope));
    if (missing.length > 0) {
      throw ErrorResponses.forbidden(`Cannot grant scopes this API key does not have: ${missing.join(", ")}`);
    }
  }

  static async createApiKey(
    auth: AuthContext,
    input: {
      name: string;
      scopes?: AuthScope[];
      expiresAt?: string | null;
    },
  ) {
    const tenant = this.requireTenant(auth);
    const scopes: AuthScope[] = input.scopes?.length ? input.scopes : ["emails:send"];
    if (
      scopes.includes("*") &&
      !isPlatformAdmin(auth.user) &&
      !roleAtLeast(tenant.role, "admin")
    ) {
      throw ErrorResponses.forbidden("Only tenant admins can create keys with the * scope");
    }
    // Same format Better Auth's api-key plugin generates and verifies.
    const token = `${API_KEY_PREFIX}${randomToken()}`;
    const keyHash = await defaultKeyHasher(token);
    const keyPrefix = token.slice(0, 12);
    const apiKey = await AuthRepository.safe(
      AuthRepository.createApiKey({
        tenantId: tenant.id,
        userId: auth.user.id,
        name: input.name,
        keyHash,
        keyPrefix,
        scopes,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      }),
      null,
    );

    if (!apiKey) throw ErrorResponses.serviceUnavailable("Database");

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        tenantId: tenant.id,
        userId: auth.user.id,
        type: "api_key_created",
        method: auth.method,
        metadata: { apiKeyId: apiKey.id, keyPrefix },
      }),
      undefined,
    );

    logger.info({ apiKeyId: apiKey.id, keyPrefix, scopes }, "API key created");

    return {
      id: apiKey.id,
      name: apiKey.name,
      keyPrefix: apiKey.keyPrefix,
      token,
      scopes: apiKey.scopes as AuthScope[],
      expiresAt: apiKey.expiresAt ? apiKey.expiresAt.toISOString() : null,
      createdAt: apiKey.createdAt.toISOString(),
    };
  }

  static async revokeApiKey(
    auth: AuthContext,
    id: string,
  ): Promise<AuthModel["revokeApiKeyResponse"]> {
    const tenant = this.requireTenant(auth);
    const existing = await AuthRepository.safe(
      AuthRepository.findApiKeyById(id, tenant.id),
      null,
    );

    if (!existing || !canManageApiKey(auth, existing.userId ?? "")) {
      throw ErrorResponses.notFound("API key");
    }

    if (existing.revokedAt) {
      throw ErrorResponses.validationError("API key is already revoked");
    }

    const revoked = await AuthRepository.safe(
      AuthRepository.revokeApiKey(id, tenant.id),
      null,
    );

    if (!revoked) throw ErrorResponses.serviceUnavailable("Database");

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        tenantId: tenant.id,
        userId: existing.userId,
        type: "api_key_revoked",
        method: auth.method,
        metadata: { apiKeyId: id },
      }),
      undefined,
    );

    return {
      id: revoked.id,
      name: revoked.name,
      keyPrefix: revoked.keyPrefix,
      scopes: revoked.scopes as AuthScope[],
      expiresAt: revoked.expiresAt ? revoked.expiresAt.toISOString() : null,
      createdAt: revoked.createdAt.toISOString(),
      revokedAt: (revoked.revokedAt ?? new Date()).toISOString(),
    };
  }

  static async renewApiKey(
    auth: AuthContext,
    id: string,
  ): Promise<AuthModel["renewApiKeyResponse"]> {
    const tenant = this.requireTenant(auth);
    const existing = await AuthRepository.safe(
      AuthRepository.findApiKeyById(id, tenant.id),
      null,
    );

    if (!existing || !canManageApiKey(auth, existing.userId ?? "")) {
      throw ErrorResponses.notFound("API key");
    }

    if (existing.revokedAt) {
      throw ErrorResponses.validationError("API key is already revoked");
    }

    await this.revokeApiKey(auth, id);

    const replacementAuth: AuthContext = {
      ...auth,
      user: {
        id: existing.user.id,
        email: existing.user.email,
        name: existing.user.name,
        role: existing.user.role,
      },
    };
    const replacement = await this.createApiKey(replacementAuth, {
      name: existing.name,
      scopes: existing.scopes as AuthScope[],
      expiresAt: existing.expiresAt ? existing.expiresAt.toISOString() : null,
    });

    return {
      ...replacement,
      revokedKeyId: id,
    };
  }

  /**
   * The caller's own keys in the current tenant, or (`all`, tenant admins
   * and platform admins) every key in the tenant. Never returns hashes.
   */
  static async listApiKeys(
    auth: AuthContext,
    all = false,
  ): Promise<AuthModel["listApiKeysResponse"]> {
    const tenant = all ? this.requireManager(auth) : this.requireTenant(auth);
    const rows = await AuthRepository.safe(
      AuthRepository.listTenantApiKeys(
        all ? { tenantId: tenant.id } : { tenantId: tenant.id, userId: auth.user.id },
      ),
      null,
    );
    if (!rows) throw ErrorResponses.serviceUnavailable("Database");

    const now = new Date();
    return {
      all,
      apiKeys: rows.map((row) => ({
        id: row.id,
        name: row.name,
        keyPrefix: row.keyPrefix,
        scopes: row.scopes as AuthScope[],
        createdAt: row.createdAt.toISOString(),
        expiresAt: isoOrNull(row.expiresAt),
        lastUsedAt: isoOrNull(row.lastUsedAt),
        revokedAt: isoOrNull(row.revokedAt),
        status: apiKeyStatus(row, now),
        owner: { id: row.ownerId, email: row.ownerEmail, name: row.ownerName },
      })),
    };
  }

  /**
   * Rename a key, change its scopes or its expiry. Same access as revoke
   * (owner, tenant admin, platform admin; 404 otherwise). Added scopes follow
   * assertMayGrantScopes. The change is written to the app log.
   */
  static async updateApiKey(
    auth: AuthContext,
    id: string,
    input: AuthModel["updateApiKeyBody"],
  ): Promise<AuthModel["apiKeySummary"]> {
    const tenant = this.requireTenant(auth);
    const existing = await AuthRepository.safe(
      AuthRepository.findApiKeyById(id, tenant.id),
      null,
    );

    if (!existing || !canManageApiKey(auth, existing.userId ?? "")) {
      throw ErrorResponses.notFound("API key");
    }
    if (existing.revokedAt) {
      throw ErrorResponses.validationError("API key is revoked");
    }

    const patch: { name?: string; scopes?: AuthScope[]; expiresAt?: Date | null } = {};
    const changes: Record<string, { from: unknown; to: unknown }> = {};

    if (input.name !== undefined && input.name !== existing.name) {
      patch.name = input.name;
      changes.name = { from: existing.name, to: input.name };
    }

    if (input.scopes !== undefined) {
      const current = existing.scopes as AuthScope[];
      const next = [...new Set(input.scopes)];
      assertMayGrantScopes(auth, next.filter((scope) => !current.includes(scope)));
      const same = next.length === current.length && next.every((scope) => current.includes(scope));
      if (!same) {
        patch.scopes = next;
        changes.scopes = { from: current, to: next };
      }
    }

    if (input.expiresAt !== undefined) {
      const next = input.expiresAt ? new Date(input.expiresAt) : null;
      if (next && next.getTime() <= Date.now()) {
        throw ErrorResponses.validationError("expiresAt must be in the future");
      }
      if ((next?.getTime() ?? null) !== (existing.expiresAt?.getTime() ?? null)) {
        patch.expiresAt = next;
        changes.expiresAt = { from: isoOrNull(existing.expiresAt), to: isoOrNull(next) };
      }
    }

    let row: typeof existing | null = existing;
    if (Object.keys(patch).length > 0) {
      const updated = await AuthRepository.safe(
        AuthRepository.updateApiKey(id, tenant.id, patch),
        null,
      );
      if (!updated) throw ErrorResponses.serviceUnavailable("Database");
      row = { ...updated, user: existing.user };

      const metadata = {
        apiKeyId: id,
        keyPrefix: existing.keyPrefix,
        ownerId: existing.userId,
        method: auth.method,
        changes,
      };
      logger.info({ tenantId: tenant.id, ...metadata }, "API key updated");
      await AuthRepository.safe(
        AuthRepository.recordLog({
          level: "info",
          message: "auth.api_key_updated",
          tenantId: tenant.id,
          userId: auth.user.id,
          metadata,
        }),
        undefined,
      );
    }

    return {
      id: row.id,
      name: row.name,
      keyPrefix: row.keyPrefix,
      scopes: row.scopes as AuthScope[],
      createdAt: row.createdAt.toISOString(),
      expiresAt: isoOrNull(row.expiresAt),
      lastUsedAt: isoOrNull(row.lastUsedAt),
      revokedAt: isoOrNull(row.revokedAt),
      status: apiKeyStatus(row),
      owner: { id: existing.user.id, email: existing.user.email, name: existing.user.name },
    };
  }
}
