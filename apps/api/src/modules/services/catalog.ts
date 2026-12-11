import type { TenantServiceAccountConfig } from "../../db/schema";

export type ServiceAuthType = NonNullable<TenantServiceAccountConfig["authType"]>;

export interface ServicePreset {
  /** Slug used in the proxy path: /api/services/<id>/... */
  id: string;
  label: string;
  description: string;
  baseUrl: string;
  authType: ServiceAuthType;
  /** Header or query parameter the key is sent in ("header" and "query" only). */
  authName?: string;
  docsUrl: string;
}

/**
 * Starting points for well-known APIs, so adding an account is "pick the
 * service, paste the key". Every value can be overridden per account, and any
 * other HTTP API works as a custom service with its own base URL.
 */
export const SERVICE_PRESETS: ServicePreset[] = [
  {
    id: "firecrawl",
    label: "Firecrawl",
    description: "Scrape, crawl and extract web pages",
    baseUrl: "https://api.firecrawl.dev",
    authType: "bearer",
    docsUrl: "https://docs.firecrawl.dev",
  },
  {
    id: "tavily",
    label: "Tavily",
    description: "Web search for agents",
    baseUrl: "https://api.tavily.com",
    authType: "bearer",
    docsUrl: "https://docs.tavily.com",
  },
  {
    id: "exa",
    label: "Exa",
    description: "Neural web search and page contents",
    baseUrl: "https://api.exa.ai",
    authType: "header",
    authName: "x-api-key",
    docsUrl: "https://docs.exa.ai",
  },
  {
    id: "serper",
    label: "Serper",
    description: "Google search results as JSON",
    baseUrl: "https://google.serper.dev",
    authType: "header",
    authName: "X-API-KEY",
    docsUrl: "https://serper.dev",
  },
  {
    id: "brave",
    label: "Brave Search",
    description: "Independent web search index",
    baseUrl: "https://api.search.brave.com",
    authType: "header",
    authName: "X-Subscription-Token",
    docsUrl: "https://api.search.brave.com/app/documentation",
  },
  {
    id: "jina",
    label: "Jina Reader",
    description: "Turn a URL into clean text",
    baseUrl: "https://r.jina.ai",
    authType: "bearer",
    docsUrl: "https://jina.ai/reader",
  },
];

const PRESETS_BY_ID = new Map(SERVICE_PRESETS.map((preset) => [preset.id, preset]));

export function findPreset(service: string): ServicePreset | undefined {
  return PRESETS_BY_ID.get(service);
}

/** Path segments under /api/services that are not service slugs. */
export const RESERVED_SERVICE_SLUGS = new Set(["accounts", "catalog"]);

export interface ResolvedServiceConfig {
  baseUrl: string;
  authType: ServiceAuthType;
  authName: string;
}

/** The account's own settings, falling back to the service's preset. */
export function resolveServiceConfig(
  service: string,
  config: TenantServiceAccountConfig,
): ResolvedServiceConfig | null {
  const preset = findPreset(service);
  const baseUrl = config.baseUrl ?? preset?.baseUrl;
  if (!baseUrl) return null;
  const authType = config.authType ?? preset?.authType ?? "bearer";
  const authName =
    config.authName ??
    preset?.authName ??
    (authType === "query" ? "api_key" : authType === "header" ? "x-api-key" : "authorization");
  return { baseUrl, authType, authName };
}
