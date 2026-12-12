import { resolveTxt } from "node:dns/promises";
import { APIError } from "better-auth/api";
import { getAuth } from "../../libs/auth";
import { env } from "../../config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../../db/schema";
import { assertProviderDestination, BlockedDestinationError } from "../../libs/outbound";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { getSecretBox } from "../../libs/secrets";
import { AuthRepository } from "../auth/repository";
import type { AuthContext, TenantRole } from "../auth/types";
import { isPlatformAdmin } from "../auth/types";
import {
  NEW_TENANT_SETTINGS,
  effectiveSettings,
  isValidDomain,
  normalizeDomain,
  requirePlatformAdmin,
  requireTenantRole,
  roleAtLeast,
  slugify,
  verificationRecordName,
  verificationRecordValue,
} from "./policy";
import {
  TenantRepository,
  type DbTenant,
  type DbTenantDomain,
  type DbTenantEmailProvider,
} from "./repository";
import { providerConfigError, type TenantModel } from "./schema";
import { assertNewAccountEmailAllowed } from "../settings/service";
import { TenantQuota } from "./quota";
import { UsageMeter } from "../usage/meter";
import {
  assertSenderAllowed,
  isPermanentSendError,
  providerDefaultSender,
  sendThroughTenantProvider,
  type TenantRoute,
} from "../email/tenant-send";

type DnsTxtResolver = (name: string) => Promise<string[][]>;
let dnsResolver: DnsTxtResolver = resolveTxt;

/** Tests swap DNS lookups for a stub. */
export function useDnsResolverForTests(resolver: DnsTxtResolver | null): void {
  dnsResolver = resolver ?? resolveTxt;
}

function pgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string") return record.code;
  return pgCode(record.cause);
}

function isUniqueViolation(error: unknown): boolean {
  return pgCode(error) === "23505";
}

function iso(value: Date): string {
  return value.toISOString();
}

function randomToken(bytes = 16): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The stored secret of a provider could not be decrypted (wrong key or a moved row). */
class UnreadableSecretError extends Error {}

/** Replaces every copy of `secret` in a provider's error message. */
export function redactSecret(message: string, secret: string | undefined): string {
  if (!secret || secret.length < 4) return message;
  return message.split(secret).join("[redacted]");
}

/** Associated data binding a provider secret to its tenant and row. */
export function providerSecretAad(tenantId: string, providerId: string): string {
  return `tenant-provider:${tenantId}:${providerId}`;
}

export function toTenantResponse(tenant: DbTenant, role: TenantRole | null): TenantModel["tenant"] {
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    status: tenant.status,
    settings: tenant.settings,
    role,
    createdAt: iso(tenant.createdAt),
    updatedAt: iso(tenant.updatedAt),
  };
}

export function toDomainResponse(domain: DbTenantDomain): TenantModel["domain"] {
  return {
    id: domain.id,
    domain: domain.domain,
    status: domain.status,
    verifiedAt: domain.verifiedAt ? iso(domain.verifiedAt) : null,
    createdAt: iso(domain.createdAt),
    verification: {
      type: "TXT",
      name: verificationRecordName(domain.domain),
      value: verificationRecordValue(domain.verificationToken),
    },
  };
}

export function toProviderResponse(provider: DbTenantEmailProvider): TenantModel["provider"] {
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    priority: provider.priority,
    enabled: provider.enabled,
    config: provider.config,
    hasSecret: Boolean(provider.secretCiphertext),
    createdAt: iso(provider.createdAt),
    updatedAt: iso(provider.updatedAt),
  };
}

const PLATFORM_ONLY_SETTINGS: Array<keyof TenantSettings> = [
  "allowPlatformProviders",
  "allowAdhocSmtp",
  "requestsPerMinute",
  "emailsPerMinute",
  "allowPlatformAi",
  "aiRequestsPerMinute",
  "serviceRequestsPerMinute",
  "aiTokensPerDay",
];

function assertSettingsAllowed(auth: AuthContext, settings: TenantSettings | undefined): void {
  if (!settings || isPlatformAdmin(auth.user)) return;
  const restricted = PLATFORM_ONLY_SETTINGS.filter((key) => settings[key] !== undefined);
  if (restricted.length > 0) {
    throw ErrorResponses.forbidden(`Only platform admins may set: ${restricted.join(", ")}`);
  }
}

/** Run a Better Auth server call, turning its errors into hub errors. */
async function callAuth<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof APIError) {
      const status = typeof error.statusCode === "number" ? error.statusCode : 400;
      const message = error.body?.message ?? error.message;
      if (status === 403) throw ErrorResponses.forbidden(message);
      if (status === 404) throw ErrorResponses.notFound("Invitation");
      if (status === 409) throw ErrorResponses.conflict(message);
      throw ErrorResponses.validationError(message);
    }
    throw error;
  }
}

async function assertDestinationAllowed(
  tenantId: string,
  config: { host?: string; endpoint?: string },
): Promise<void> {
  try {
    await assertProviderDestination(tenantId, DEFAULT_TENANT_ID, config);
  } catch (error) {
    if (error instanceof BlockedDestinationError) throw ErrorResponses.validationError(error.message);
    throw error;
  }
}

async function audit(
  auth: AuthContext,
  tenantId: string,
  action: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  logger.info({ tenantId, action, ...metadata }, "Tenant change");
  await AuthRepository.safe(
    AuthRepository.recordLog({
      level: "info",
      message: `tenant.${action}`,
      tenantId,
      userId: auth.user.id,
      metadata,
    }),
    undefined,
  );
}

export class TenantService {
  // ---------------------------------------------------------------- tenants

  static async list(auth: AuthContext, all: boolean): Promise<TenantModel["tenant"][]> {
    if (all) {
      requirePlatformAdmin(auth);
      const tenants = await TenantRepository.listAll(500);
      return tenants.map((tenant) => toTenantResponse(tenant, null));
    }
    const rows = await TenantRepository.listForUser(auth.user.id);
    return rows.map((row) => toTenantResponse(row.tenant, row.role));
  }

  static async current(auth: AuthContext): Promise<TenantModel["tenant"]> {
    const tenant = requireTenantRole(auth, "member");
    const row = await TenantRepository.findById(tenant.id);
    if (!row) throw ErrorResponses.notFound("Tenant");
    return toTenantResponse(row, tenant.role);
  }

  static async create(auth: AuthContext, input: TenantModel["createBody"]): Promise<TenantModel["tenant"]> {
    if (auth.method === "api_key") {
      throw ErrorResponses.forbidden("API keys are bound to one tenant and cannot create tenants");
    }
    assertSettingsAllowed(auth, input.settings);

    if (!isPlatformAdmin(auth.user)) {
      const owned = await TenantRepository.countOwnedBy(auth.user.id);
      if (owned >= env.TENANT_MAX_OWNED_PER_USER) {
        throw ErrorResponses.forbidden(
          `A user may own at most ${env.TENANT_MAX_OWNED_PER_USER} tenants`,
        );
      }
    }

    const slug = input.slug ?? slugify(input.name);
    if (!slug) throw ErrorResponses.validationError("Tenant name must contain letters or digits");

    try {
      const tenant = await TenantRepository.create(
        { slug, name: input.name, settings: { ...NEW_TENANT_SETTINGS, ...input.settings } },
        auth.user.id,
      );
      await audit(auth, tenant.id, "created", { slug });
      return toTenantResponse(tenant, "owner");
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`Tenant slug "${slug}" is taken`);
      throw error;
    }
  }

  static async update(auth: AuthContext, input: TenantModel["updateBody"]): Promise<TenantModel["tenant"]> {
    const tenant = requireTenantRole(auth, "admin");
    if (input.status !== undefined) requirePlatformAdmin(auth);
    assertSettingsAllowed(auth, input.settings);

    const existing = await TenantRepository.findById(tenant.id);
    if (!existing) throw ErrorResponses.notFound("Tenant");

    const updated = await TenantRepository.update(tenant.id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.settings ? { settings: { ...existing.settings, ...input.settings } } : {}),
    });
    if (!updated) throw ErrorResponses.notFound("Tenant");
    await audit(auth, tenant.id, "updated", { fields: Object.keys(input) });
    return toTenantResponse(updated, tenant.role);
  }

  // ---------------------------------------------------------------- members

  static async listMembers(auth: AuthContext): Promise<TenantModel["member"][]> {
    const tenant = requireTenantRole(auth, "admin");
    const members = await TenantRepository.listMembers(tenant.id, 500);
    return members.map((member) => ({
      ...member,
      joinedAt: iso(member.joinedAt),
      lastSeenAt: member.lastSeenAt ? iso(member.lastSeenAt) : null,
    }));
  }

  private static assertCanGrant(auth: AuthContext, role: TenantRole): void {
    const tenant = requireTenantRole(auth, "admin");
    if (role === "owner" && !isPlatformAdmin(auth.user) && !roleAtLeast(tenant.role, "owner")) {
      throw ErrorResponses.forbidden("Only owners can grant the owner role");
    }
  }

  static async addMember(
    auth: AuthContext,
    input: TenantModel["addMemberBody"],
  ): Promise<TenantModel["member"]> {
    const tenant = requireTenantRole(auth, "admin");
    this.assertCanGrant(auth, input.role);

    if (!(await TenantRepository.findUserByEmail(input.email))) assertNewAccountEmailAllowed(input.email);
    // A tenant admin may add people, but not rename someone else's account.
    const user = await AuthRepository.upsertUser({
      email: input.email,
      name: input.name,
      role: "user",
      keepExistingName: true,
    });
    if (!user) throw ErrorResponses.serviceUnavailable("Database");
    // Adding someone who is already a member would overwrite their role and
    // skip the owner checks in updateMember; role changes go through there.
    if (await TenantRepository.getMembership(tenant.id, user.id)) {
      throw ErrorResponses.conflict(`${input.email} is already a member; change their role instead`);
    }
    await TenantRepository.upsertMember(tenant.id, user.id, input.role);
    await audit(auth, tenant.id, "member_added", { memberUserId: user.id, role: input.role });

    const member = (await TenantRepository.listMembers(tenant.id, 1000)).find(
      (row) => row.userId === user.id,
    );
    if (!member) throw ErrorResponses.internalError("Member was not saved");
    return {
      ...member,
      joinedAt: iso(member.joinedAt),
      lastSeenAt: member.lastSeenAt ? iso(member.lastSeenAt) : null,
    };
  }

  static async updateMember(
    auth: AuthContext,
    userId: string,
    role: TenantRole,
  ): Promise<{ userId: string; role: TenantRole }> {
    const tenant = requireTenantRole(auth, "admin");
    this.assertCanGrant(auth, role);

    const current = await TenantRepository.getMembership(tenant.id, userId);
    if (!current) throw ErrorResponses.notFound("Member");
    if (current === "owner" && role !== "owner") {
      this.assertCanGrant(auth, "owner");
      if ((await TenantRepository.countOwners(tenant.id)) <= 1) {
        throw ErrorResponses.validationError("A tenant needs at least one owner");
      }
    }

    await TenantRepository.upsertMember(tenant.id, userId, role);
    await audit(auth, tenant.id, "member_role_changed", { memberUserId: userId, from: current, to: role });
    return { userId, role };
  }

  static async removeMember(auth: AuthContext, userId: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    const current = await TenantRepository.getMembership(tenant.id, userId);
    if (!current) throw ErrorResponses.notFound("Member");
    if (current === "owner") {
      this.assertCanGrant(auth, "owner");
      if ((await TenantRepository.countOwners(tenant.id)) <= 1) {
        throw ErrorResponses.validationError("A tenant needs at least one owner");
      }
    }
    await TenantRepository.removeMember(tenant.id, userId);
    await audit(auth, tenant.id, "member_removed", { memberUserId: userId });
  }

  // ------------------------------------------------------------ invitations

  static async listInvitations(auth: AuthContext): Promise<TenantModel["invitation"][]> {
    const tenant = requireTenantRole(auth, "admin");
    const rows = await TenantRepository.listPendingInvitations(tenant.id);
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      status: row.status,
      expiresAt: iso(row.expiresAt),
      createdAt: iso(row.createdAt),
    }));
  }

  /**
   * Invite by email through Better Auth, which emails an accept link. Needs a
   * signed-in tenant admin: the invitation records who invited.
   */
  static async invite(
    auth: AuthContext,
    request: Request,
    input: TenantModel["inviteBody"],
  ): Promise<TenantModel["invitation"]> {
    const tenant = requireTenantRole(auth, "admin");
    this.assertCanGrant(auth, input.role);
    if (auth.method !== "session") {
      throw ErrorResponses.forbidden("Invitations are sent from a signed-in dashboard session");
    }
    const invitation = await callAuth(() =>
      getAuth().api.createInvitation({
        headers: request.headers,
        body: { email: input.email, role: input.role, organizationId: tenant.id },
      }),
    );
    await audit(auth, tenant.id, "invitation_sent", { invitationId: invitation.id, role: input.role });
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role as TenantRole,
      status: invitation.status,
      expiresAt: new Date(invitation.expiresAt).toISOString(),
      createdAt: new Date(invitation.createdAt ?? Date.now()).toISOString(),
    };
  }

  static async cancelInvitation(auth: AuthContext, request: Request, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    if (auth.method !== "session") {
      throw ErrorResponses.forbidden("Invitations are managed from a signed-in dashboard session");
    }
    // Only invitations of the tenant this request acts on.
    if (!(await TenantRepository.findInvitation(tenant.id, id))) throw ErrorResponses.notFound("Invitation");
    await callAuth(() => getAuth().api.cancelInvitation({ headers: request.headers, body: { invitationId: id } }));
    await audit(auth, tenant.id, "invitation_cancelled", { invitationId: id });
  }

  // ---------------------------------------------------------------- domains

  static async listDomains(auth: AuthContext): Promise<TenantModel["domain"][]> {
    const tenant = requireTenantRole(auth, "member");
    const domains = await TenantRepository.listDomains(tenant.id);
    return domains.map(toDomainResponse);
  }

  static async addDomain(auth: AuthContext, rawDomain: string): Promise<TenantModel["domain"]> {
    const tenant = requireTenantRole(auth, "admin");
    const domain = normalizeDomain(rawDomain);
    if (!isValidDomain(domain)) throw ErrorResponses.validationError(`"${rawDomain}" is not a valid domain`);
    const verifiedElsewhere = await TenantRepository.findVerifiedDomain(domain);
    if (verifiedElsewhere && verifiedElsewhere.tenantId !== tenant.id) {
      throw ErrorResponses.conflict(`Domain "${domain}" is already verified by another tenant`);
    }

    try {
      const row = await TenantRepository.createDomain({
        tenantId: tenant.id,
        domain,
        verificationToken: randomToken(),
      });
      await audit(auth, tenant.id, "domain_added", { domain });
      return toDomainResponse(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ErrorResponses.conflict(`Domain "${domain}" is already added to this tenant`);
      }
      throw error;
    }
  }

  /**
   * Verify ownership by DNS: the tenant publishes
   * `_rinci-hub.<domain> TXT "rinci-hub-verify=<token>"`.
   */
  static async verifyDomain(auth: AuthContext, id: string): Promise<TenantModel["domain"]> {
    const tenant = requireTenantRole(auth, "admin");
    const domain = await TenantRepository.findDomain(tenant.id, id);
    if (!domain) throw ErrorResponses.notFound("Domain");
    if (domain.status === "verified") return toDomainResponse(domain);

    const recordName = verificationRecordName(domain.domain);
    const expected = verificationRecordValue(domain.verificationToken);
    let records: string[][] = [];
    try {
      records = await dnsResolver(recordName);
    } catch (error) {
      logger.info({ err: error, domain: domain.domain }, "Domain verification lookup failed");
    }

    const found = records.some((chunks) => chunks.join("").trim() === expected);
    if (!found) {
      throw ErrorResponses.validationError(
        `TXT record ${recordName} with value "${expected}" was not found. DNS changes can take a few minutes.`,
      );
    }

    let verified: DbTenantDomain | null;
    try {
      verified = await TenantRepository.markDomainVerified(tenant.id, id);
    } catch (error) {
      // Another tenant proved ownership first.
      if (isUniqueViolation(error)) {
        throw ErrorResponses.conflict(`Domain "${domain.domain}" is already verified by another tenant`);
      }
      throw error;
    }
    if (!verified) throw ErrorResponses.notFound("Domain");
    await audit(auth, tenant.id, "domain_verified", { domain: domain.domain });
    return toDomainResponse(verified);
  }

  static async removeDomain(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    const removed = await TenantRepository.deleteDomain(tenant.id, id);
    if (!removed) throw ErrorResponses.notFound("Domain");
    await audit(auth, tenant.id, "domain_removed", { domainId: id });
  }

  // ---------------------------------------------------------- email providers

  private static secretBox() {
    const box = getSecretBox(env.TENANT_SECRET_KEY);
    if (!box) {
      throw ErrorResponses.serviceUnavailable(
        "Tenant provider storage (TENANT_SECRET_KEY is not configured)",
      );
    }
    return box;
  }

  static async listProviders(auth: AuthContext): Promise<TenantModel["provider"][]> {
    const tenant = requireTenantRole(auth, "admin");
    const providers = await TenantRepository.listProviders(tenant.id);
    return providers.map(toProviderResponse);
  }

  static async createProvider(
    auth: AuthContext,
    input: TenantModel["createProviderBody"],
  ): Promise<TenantModel["provider"]> {
    const tenant = requireTenantRole(auth, "admin");
    await assertDestinationAllowed(tenant.id, input.config);
    const box = this.secretBox();
    const id = crypto.randomUUID();

    try {
      const row = await TenantRepository.createProvider({
        id,
        tenantId: tenant.id,
        name: input.name,
        type: input.type,
        priority: input.priority,
        enabled: input.enabled,
        config: input.config,
        secretCiphertext: box.encrypt(input.secret, providerSecretAad(tenant.id, id)),
      });
      await audit(auth, tenant.id, "provider_added", { providerId: id, type: input.type });
      return toProviderResponse(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ErrorResponses.conflict(`A provider named "${input.name}" already exists`);
      }
      throw error;
    }
  }

  static async updateProvider(
    auth: AuthContext,
    id: string,
    input: TenantModel["updateProviderBody"],
  ): Promise<TenantModel["provider"]> {
    const tenant = requireTenantRole(auth, "admin");
    const existing = await TenantRepository.findProvider(tenant.id, id);
    if (!existing) throw ErrorResponses.notFound("Email provider");

    const config = input.config ? { ...existing.config, ...input.config } : undefined;
    const configError = config ? providerConfigError(existing.type, config) : null;
    if (configError) throw ErrorResponses.validationError(configError);
    if (config) await assertDestinationAllowed(tenant.id, config);

    const updated = await TenantRepository.updateProvider(tenant.id, id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(config ? { config } : {}),
      ...(input.secret
        ? { secretCiphertext: this.secretBox().encrypt(input.secret, providerSecretAad(tenant.id, id)) }
        : {}),
    });
    if (!updated) throw ErrorResponses.notFound("Email provider");
    await audit(auth, tenant.id, "provider_updated", {
      providerId: id,
      fields: Object.keys(input).filter((key) => key !== "secret").concat(input.secret ? ["secret"] : []),
    });
    return toProviderResponse(updated);
  }

  static async removeProvider(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    const removed = await TenantRepository.deleteProvider(tenant.id, id);
    if (!removed) throw ErrorResponses.notFound("Email provider");
    await audit(auth, tenant.id, "provider_removed", { providerId: id });
  }

  /**
   * Sends one email through this provider only, right away: no queue and no
   * fallback. Works for disabled providers too, so a provider can be checked
   * before it is enabled. A refusal by the provider is a result (ok: false),
   * not an HTTP error. The send is recorded as an email event.
   */
  static async testProvider(
    auth: AuthContext,
    id: string,
    input: TenantModel["testProviderBody"],
    requestId?: string,
  ): Promise<TenantModel["testProviderResult"]> {
    const tenant = requireTenantRole(auth, "admin");
    const row = await TenantRepository.findProvider(tenant.id, id);
    if (!row) throw ErrorResponses.notFound("Email provider");
    await TenantQuota.consumeProviderTest(tenant);
    const box = this.secretBox();

    const provider = { id: row.id, name: row.name, type: row.type };
    const subject = input.subject ?? `Test email through ${row.name}`;
    const text =
      input.text ?? `This is a test email sent through the email provider "${row.name}". If you can read it, the provider works.`;
    const jobId = `test_${crypto.randomUUID().replaceAll("-", "")}`;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let secret: string | undefined;
    let from: string | undefined;

    const record = (status: "sent" | "failed", result: { messageId?: string; error?: string }) =>
      AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth,
          requestId,
          jobId,
          to: input.to,
          subject,
          status,
          provider: row.type,
          providerId: row.id,
          messageId: result.messageId ?? null,
          error: result.error ?? null,
          metadata: {
            test: true,
            providerId: row.id,
            providerName: row.name,
            route: "tenant",
            from: from ?? null,
            body: text,
            html: input.html ?? null,
          },
        }),
        undefined,
      );

    try {
      try {
        secret = box.decrypt(row.secretCiphertext, providerSecretAad(tenant.id, row.id));
      } catch {
        throw new UnreadableSecretError(
          "The stored secret could not be read. Save the provider again with a new secret.",
        );
      }
      const route: TenantRoute = {
        source: "tenant",
        provider: row.type,
        providerId: row.id,
        name: row.name,
        config: row.config,
        secret,
      };
      from = providerDefaultSender(route, auth.user.name ?? undefined);
      const settings = effectiveSettings(tenant.id, tenant.settings);
      const allowedDomains = settings.enforceVerifiedDomains
        ? await TenantRepository.listVerifiedDomainNames(tenant.id)
        : null;
      assertSenderAllowed(from, allowedDomains);

      const messageId = await sendThroughTenantProvider(
        route,
        { from, to: input.to, subject, text, html: input.html },
        tenant.id,
      );
      const durationMs = elapsed();
      await record("sent", { messageId });
      await UsageMeter.record({
        tenantId: tenant.id,
        kind: "email",
        provider: `tenant:${row.name}`,
        refId: jobId,
        userId: auth.user.id,
        requestId: requestId ?? null,
        durationMs,
        metadata: { test: true, providerId: row.id },
      });
      logger.info({ providerId: row.id, messageId, durationMs }, "Provider test email sent");
      return { ok: true, messageId, provider, durationMs };
    } catch (error) {
      const durationMs = elapsed();
      const message = redactSecret(error instanceof Error ? error.message : String(error), secret);
      await record("failed", { error: message });
      logger.warn({ providerId: row.id, type: row.type, error: message }, "Provider test email failed");
      return {
        ok: false,
        error: message,
        retryable: !(error instanceof UnreadableSecretError) && !isPermanentSendError(error),
        provider,
        durationMs,
      };
    }
  }
}
