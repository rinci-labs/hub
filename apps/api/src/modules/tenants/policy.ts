import type { TenantSettings } from "../../db/schema";
import { DEFAULT_TENANT_ID } from "../../db/schema";
import type { AuthContext, AuthScope, AuthTenant, TenantRole } from "../auth/types";
import { isPlatformAdmin } from "../auth/types";
import { ErrorResponses } from "../../libs/errors";

/** Settings a brand-new tenant starts with: isolated until it configures itself. */
type PolicyFlags = "allowPlatformProviders" | "enforceVerifiedDomains" | "allowAdhocSmtp" | "allowPlatformAi";

export const NEW_TENANT_SETTINGS: Required<Pick<TenantSettings, PolicyFlags>> = {
  allowPlatformProviders: false,
  enforceVerifiedDomains: true,
  allowAdhocSmtp: false,
  allowPlatformAi: false,
};

/** Effective settings, filling unset flags. The default tenant keeps legacy behaviour. */
export function effectiveSettings(
  tenantId: string,
  settings: TenantSettings,
): Required<Pick<TenantSettings, PolicyFlags>> & TenantSettings {
  const legacy = tenantId === DEFAULT_TENANT_ID;
  return {
    ...settings,
    allowPlatformProviders: settings.allowPlatformProviders ?? legacy,
    enforceVerifiedDomains: settings.enforceVerifiedDomains ?? !legacy,
    allowAdhocSmtp: settings.allowAdhocSmtp ?? legacy,
    allowPlatformAi: settings.allowPlatformAi ?? legacy,
  };
}

const ROLE_RANK: Record<TenantRole, number> = { member: 0, admin: 1, owner: 2 };

export function roleAtLeast(role: TenantRole, required: TenantRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

export function requireTenant(auth: AuthContext): AuthTenant {
  if (!auth.tenant) {
    throw ErrorResponses.forbidden(
      "No tenant selected. Send an x-tenant-id header or create a tenant first.",
    );
  }
  return auth.tenant;
}

/** Tenant admins/owners, or platform admins acting on the tenant. */
export function requireTenantRole(auth: AuthContext, required: TenantRole): AuthTenant {
  const tenant = requireTenant(auth);
  if (isPlatformAdmin(auth.user) || roleAtLeast(tenant.role, required)) return tenant;
  throw ErrorResponses.forbidden(`Tenant ${required} role required`);
}

export function requirePlatformAdmin(auth: AuthContext): void {
  if (!isPlatformAdmin(auth.user)) throw ErrorResponses.forbidden("Platform admin access required");
}

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

export function isValidDomain(value: string): boolean {
  return DOMAIN_PATTERN.test(value);
}

/** The domain part of "Name <user@example.com>" or "user@example.com". */
export function emailDomain(address: string | undefined | null): string | undefined {
  if (!address) return undefined;
  const bracket = address.match(/<([^>]+)>/);
  const email = (bracket?.[1] ?? address).trim();
  const at = email.lastIndexOf("@");
  if (at < 1) return undefined;
  return normalizeDomain(email.slice(at + 1));
}

/** True when `domain` equals a verified domain or is a subdomain of one. */
export function isDomainCovered(domain: string, verifiedDomains: readonly string[]): boolean {
  return verifiedDomains.some(
    (verified) => domain === verified || domain.endsWith(`.${verified}`),
  );
}

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    // NFKD splits "é" into "e" plus a combining accent; drop the accents.
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export function verificationRecordName(domain: string): string {
  return `_rinci-hub.${domain}`;
}

export function verificationRecordValue(token: string): string {
  return `rinci-hub-verify=${token}`;
}

/**
 * API keys need `scope`; signed-in dashboard sessions, which only carry the "user"
 * scope, may act when they are tenant admins.
 */
export function requireScopeOrTenantAdmin(auth: AuthContext, scope: AuthScope): AuthTenant {
  const tenant = requireTenant(auth);
  if (auth.scopes.includes("*") || auth.scopes.includes(scope)) return tenant;
  if (auth.method === "session") return requireTenantRole(auth, "admin");
  throw ErrorResponses.forbidden(`Missing required scope: ${scope}`);
}
