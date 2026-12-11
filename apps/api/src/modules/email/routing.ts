import { env } from "../../config/env";
import type { EmailProviderName, EmailProviderType } from "../../config/env.shared";
import { getEmailProviderOrder } from "../../config/email-providers";
import { getDatabase } from "../../db/client";
import { DEFAULT_TENANT_ID, type TenantProviderConfig } from "../../db/schema";
import { logger } from "../../libs/logger";
import { getSecretBox } from "../../libs/secrets";
import { effectiveSettings } from "../tenants/policy";
import { TenantRepository } from "../tenants/repository";
import { providerSecretAad } from "../tenants/service";

export type DeliveryRoute =
  | { source: "platform"; provider: EmailProviderName }
  | {
      source: "tenant";
      provider: EmailProviderType;
      providerId: string;
      name: string;
      config: TenantProviderConfig;
      secret: string;
    };

export interface DeliveryPlan {
  tenantId: string;
  routes: DeliveryRoute[];
  /** Verified sender domains, when the tenant enforces them; null = no restriction. */
  allowedDomains: string[] | null;
  /** Why the plan has no routes (for the failure event). */
  emptyReason?: string;
}

/**
 * Decide which providers deliver a tenant's email, in order:
 * the tenant's own enabled providers (by priority), else — if the tenant is
 * allowed to — the platform providers from env/Redis routing.
 */
export async function planDelivery(tenantId: string | null | undefined): Promise<DeliveryPlan> {
  const id = tenantId ?? DEFAULT_TENANT_ID;

  // Without a database only the legacy single-tenant path can work.
  if (!getDatabase()) {
    if (id !== DEFAULT_TENANT_ID) {
      return { tenantId: id, routes: [], allowedDomains: null, emptyReason: "Database unavailable" };
    }
    const order = await getEmailProviderOrder();
    return {
      tenantId: id,
      routes: order.map((provider) => ({ source: "platform", provider })),
      allowedDomains: null,
      emptyReason: order.length ? undefined : "No email providers are enabled",
    };
  }

  const tenant = await TenantRepository.findById(id);
  if (!tenant) {
    return { tenantId: id, routes: [], allowedDomains: null, emptyReason: "Tenant not found" };
  }
  if (tenant.status !== "active") {
    return { tenantId: id, routes: [], allowedDomains: null, emptyReason: "Tenant is suspended" };
  }

  const settings = effectiveSettings(tenant.id, tenant.settings);
  const routes: DeliveryRoute[] = [];

  const tenantProviders = await TenantRepository.listEnabledProviders(tenant.id);
  if (tenantProviders.length > 0) {
    const box = getSecretBox(env.TENANT_SECRET_KEY);
    for (const provider of tenantProviders) {
      if (!box) {
        logger.error({ providerId: provider.id }, "TENANT_SECRET_KEY missing; cannot use tenant provider");
        continue;
      }
      try {
        routes.push({
          source: "tenant",
          provider: provider.type,
          providerId: provider.id,
          name: provider.name,
          config: provider.config,
          secret: box.decrypt(provider.secretCiphertext, providerSecretAad(tenant.id, provider.id)),
        });
      } catch (error) {
        logger.error({ err: error, providerId: provider.id }, "Tenant provider secret could not be decrypted");
      }
    }
  }

  if (routes.length === 0 && settings.allowPlatformProviders) {
    for (const provider of await getEmailProviderOrder()) {
      routes.push({ source: "platform", provider });
    }
  }

  const allowedDomains = settings.enforceVerifiedDomains
    ? await TenantRepository.listVerifiedDomainNames(tenant.id)
    : null;

  return {
    tenantId: tenant.id,
    routes,
    allowedDomains,
    emptyReason: routes.length
      ? undefined
      : tenantProviders.length
        ? "Tenant email providers could not be loaded"
        : "No email providers are configured for this tenant",
  };
}
