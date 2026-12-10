import { env } from "../../config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../../db/schema";
import { ErrorResponses } from "../../libs/errors";
import { getSecretBox } from "../../libs/secrets";
import { effectiveSettings } from "../tenants/policy";
import { AiProviderRepository, type DbTenantAiProvider } from "./repository";
import type { AiProviderName, ProviderConnection } from "./types";

export const AI_PROVIDER_NAMES: readonly AiProviderName[] = ["anthropic", "openai", "gemini"];

export interface AiRoute {
  source: "tenant" | "platform";
  provider: AiProviderName;
  /** Tenant provider row id, for tenant routes. */
  providerId?: string;
  /** Display name: the tenant provider's name, or the provider type for platform routes. */
  name: string;
  model: string;
  connection: ProviderConnection;
  pricing?: { inputPerMTok: number; outputPerMTok: number };
}

/** Associated data binding an AI provider secret to its tenant and row. */
export function aiProviderSecretAad(tenantId: string, providerId: string): string {
  return `tenant-ai-provider:${tenantId}:${providerId}`;
}

export const PLATFORM_BASE_URLS: Record<AiProviderName, () => string> = {
  anthropic: () => env.ANTHROPIC_BASE_URL,
  openai: () => env.OPENAI_BASE_URL,
  gemini: () => env.GEMINI_BASE_URL,
};

function platformKey(provider: AiProviderName): string | undefined {
  switch (provider) {
    case "anthropic":
      return env.ANTHROPIC_API_KEY;
    case "openai":
      return env.OPENAI_API_KEY;
    case "gemini":
      return env.GEMINI_API_KEY;
  }
}

/** Providers configured in env, in AI_PROVIDER_ORDER. */
export function platformProviders(): AiProviderName[] {
  return env.AI_PROVIDER_ORDER.filter((provider) => Boolean(platformKey(provider)));
}

/** Guess the vendor from a well-known model family name. */
export function inferProvider(model: string): AiProviderName | undefined {
  const name = model.toLowerCase();
  if (name.startsWith("claude")) return "anthropic";
  if (name.startsWith("gemini") || name.startsWith("models/gemini")) return "gemini";
  if (/^(gpt|o\d|chatgpt|text-embedding)/.test(name)) return "openai";
  return undefined;
}

export interface ModelSpec {
  /** Tenant provider name the spec pins to, if its prefix names one. */
  providerName?: string;
  /** Provider type the spec pins to, if its prefix is a type. */
  providerType?: AiProviderName;
  /** Model id without the routing prefix; empty means "the provider's default". */
  model: string;
}

/**
 * "anthropic/claude-x" pins a provider type, "my-openrouter/meta-llama/x" pins a
 * tenant provider by name, and anything else ("meta-llama/x", "claude-x") is a
 * bare model id. Only a known prefix is stripped, so vendor-style model ids that
 * contain slashes (OpenRouter) pass through unchanged.
 */
export function parseModelSpec(spec: string, tenantProviderNames: readonly string[]): ModelSpec {
  const trimmed = spec.trim();
  const slash = trimmed.indexOf("/");
  if (slash === -1) {
    const lower = trimmed.toLowerCase();
    if ((AI_PROVIDER_NAMES as readonly string[]).includes(lower)) {
      return { providerType: lower as AiProviderName, model: "" };
    }
    const named = tenantProviderNames.find((name) => name.toLowerCase() === lower);
    if (named) return { providerName: named, model: "" };
    return { model: trimmed };
  }
  const prefix = trimmed.slice(0, slash).toLowerCase();
  const rest = trimmed.slice(slash + 1);
  const named = tenantProviderNames.find((name) => name.toLowerCase() === prefix);
  if (named) return { providerName: named, model: rest };
  if ((AI_PROVIDER_NAMES as readonly string[]).includes(prefix)) {
    return { providerType: prefix as AiProviderName, model: rest };
  }
  return { model: trimmed };
}

function decryptSecret(tenantId: string, row: DbTenantAiProvider): string {
  const box = getSecretBox(env.TENANT_SECRET_KEY);
  if (!box) {
    throw ErrorResponses.serviceUnavailable("Tenant AI providers (TENANT_SECRET_KEY is not configured)");
  }
  return box.decrypt(row.secretCiphertext, aiProviderSecretAad(tenantId, row.id));
}

function allowsModel(row: DbTenantAiProvider, model: string): boolean {
  const models = row.config.models ?? [];
  return models.length === 0 || models.includes(model);
}

export interface PlanInput {
  tenantId: string;
  settings: TenantSettings;
  /** Requested model spec, then fallbacks in order. */
  models: string[];
}

export interface AiPlan {
  routes: AiRoute[];
  /** Why no route was found, when routes is empty. */
  emptyReason?: string;
}

/**
 * Turn requested models into an ordered list of provider routes: the tenant's
 * own providers (by priority) first, then platform providers when allowed.
 * Secrets are decrypted here and only live in memory for the call.
 */
export async function planAiRoutes(input: PlanInput): Promise<AiPlan> {
  const settings = effectiveSettings(input.tenantId, input.settings);
  const rows = await AiProviderRepository.listEnabled(input.tenantId).catch((error: unknown) => {
    // No database (tests, minimal installs): only platform providers apply.
    if (error instanceof Error && error.message === "Database is not configured") return [];
    throw error;
  });
  return buildRoutes({
    tenantId: input.tenantId,
    allowPlatformAi: settings.allowPlatformAi,
    rows,
    platform: settings.allowPlatformAi ? platformProviders() : [],
    models: input.models,
    defaultModel: env.AI_DEFAULT_MODEL,
    decrypt: (row) => decryptSecret(input.tenantId, row),
    platformKey: (provider) => platformKey(provider) as string,
    baseUrl: (provider) => PLATFORM_BASE_URLS[provider](),
    timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
  });
}

export interface BuildRoutesInput {
  tenantId: string;
  allowPlatformAi: boolean;
  rows: DbTenantAiProvider[];
  platform: AiProviderName[];
  models: string[];
  defaultModel?: string;
  decrypt: (row: DbTenantAiProvider) => string;
  platformKey: (provider: AiProviderName) => string;
  /** Default API base URL per provider type. */
  baseUrl: (provider: AiProviderName) => string;
  timeoutMs: number;
}

/** Pure routing: which provider accounts may serve the requested models, in order. */
export function buildRoutes(input: BuildRoutesInput): AiPlan {
  const { rows, platform } = input;
  const names = rows.map((row) => row.name);

  const requested = input.models.length ? input.models : input.defaultModel ? [input.defaultModel] : [];
  if (requested.length === 0) {
    return { routes: [], emptyReason: "No model given and AI_DEFAULT_MODEL is not set" };
  }

  const routes: AiRoute[] = [];
  const seen = new Set<string>();
  const add = (route: AiRoute) => {
    const key = `${route.source}:${route.providerId ?? route.provider}:${route.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    routes.push(route);
  };

  for (const raw of requested) {
    const spec = parseModelSpec(raw, names);
    const inferred = spec.providerType ?? (spec.model ? inferProvider(spec.model) : undefined);

    for (const row of rows) {
      if (spec.providerName && row.name !== spec.providerName) continue;
      if (spec.providerType && row.type !== spec.providerType) continue;
      const model = spec.model || row.config.defaultModel || "";
      if (!model) continue;
      const explicitlyListed = (row.config.models ?? []).includes(model);
      // Without an allowlist, don't send a model to a vendor that can't serve it.
      if (!spec.providerName && !explicitlyListed && inferred && row.type !== inferred) continue;
      if (!allowsModel(row, model)) continue;
      add({
        source: "tenant",
        provider: row.type,
        providerId: row.id,
        name: row.name,
        model,
        connection: {
          apiKey: input.decrypt(row),
          baseUrl: row.config.baseUrl ?? input.baseUrl(row.type),
          timeoutMs: input.timeoutMs,
        },
        pricing: row.config.pricing?.[model] ?? row.config.pricing?.["*"],
      });
    }

    if (spec.providerName) continue;
    for (const provider of platform) {
      if (spec.providerType && provider !== spec.providerType) continue;
      if (inferred && provider !== inferred) continue;
      const model = spec.model;
      if (!model) continue;
      add({
        source: "platform",
        provider,
        name: provider,
        model,
        connection: {
          apiKey: input.platformKey(provider),
          baseUrl: input.baseUrl(provider),
          timeoutMs: input.timeoutMs,
        },
      });
    }
  }

  if (routes.length > 0) return { routes };
  if (rows.length === 0 && platform.length === 0) {
    return {
      routes: [],
      emptyReason:
        input.tenantId === DEFAULT_TENANT_ID || input.allowPlatformAi
          ? "No AI providers are configured"
          : "This tenant has no AI providers; add one under /api/ai/providers",
    };
  }
  return { routes: [], emptyReason: `No configured AI provider serves: ${requested.join(", ")}` };
}
