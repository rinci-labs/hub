/**
 * Client calls and types for API key management (`/api/auth/api-keys`).
 *
 * Plain functions that take the page's ApiClient, so they send the same auth
 * headers and tenant and raise the same readable errors as every other call.
 * Renew and revoke already exist on ApiClient (`renewApiKey`, `revokeApiKey`).
 */
import type { KyInstance } from "ky";

import type { ApiClient, AuthSession, RenewApiKeyResponse, RevokeApiKeyResponse } from "./api";

export const API_KEY_SCOPES = [
  "*",
  "user",
  "emails:send",
  "tasks:enqueue",
  "ai:invoke",
  "workflows:run",
  "services:invoke",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export type ApiKeyStatus = "active" | "expired" | "revoked";

/** A key as listed: never carries the token or its hash. */
export type ApiKeySummary = {
  id: string;
  name: string;
  /** First characters of the token, safe to show. */
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: ApiKeyStatus;
  owner: { id: string; email: string; name: string | null };
};

export type ApiKeyList = { apiKeys: ApiKeySummary[]; all: boolean };

export type CreateApiKeyInput = {
  name: string;
  scopes: string[];
  /** ISO date-time, or null for a key that never expires. */
  expiresAt: string | null;
};

/** The only response that carries the token. Show it once. */
export type CreatedApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  token: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
};

export type UpdateApiKeyInput = {
  name?: string;
  scopes?: string[];
  expiresAt?: string | null;
};

export type { RenewApiKeyResponse, RevokeApiKeyResponse };

/**
 * ApiClient keeps its ky instance and error handling private. TypeScript's
 * `private` is compile time only; reach them through a cast (as
 * cloudflare-api.ts does) instead of duplicating headers and error messages.
 */
type Internals = {
  client: KyInstance;
  json<T>(request: Promise<Response>): Promise<T>;
};

function internals(client: ApiClient): Internals {
  return client as unknown as Internals;
}

/** GET /api/auth/api-keys: your keys, or (`all`, admins) every key in the tenant. */
export function listApiKeys(client: ApiClient, options: { all?: boolean } = {}): Promise<ApiKeyList> {
  const self = internals(client);
  return self.json<ApiKeyList>(
    self.client.get("auth/api-keys", options.all ? { searchParams: { all: "true" } } : {}),
  );
}

/** POST /api/auth/api-keys. The response holds the token, shown only once. */
export function createApiKey(client: ApiClient, input: CreateApiKeyInput): Promise<CreatedApiKey> {
  const self = internals(client);
  return self.json<CreatedApiKey>(self.client.post("auth/api-keys", { json: input }));
}

/** PATCH /api/auth/api-keys/:id: name, scopes or expiry. */
export function updateApiKey(client: ApiClient, id: string, input: UpdateApiKeyInput): Promise<ApiKeySummary> {
  const self = internals(client);
  return self.json<ApiKeySummary>(
    self.client.patch(`auth/api-keys/${encodeURIComponent(id)}`, { json: input }),
  );
}

/** POST /api/auth/api-keys/:id/renew: revokes the key and returns a new token. */
export function renewApiKey(client: ApiClient, id: string): Promise<RenewApiKeyResponse> {
  return client.renewApiKey(encodeURIComponent(id));
}

/** DELETE /api/auth/api-keys/:id. */
export function revokeApiKey(client: ApiClient, id: string): Promise<RevokeApiKeyResponse> {
  return client.revokeApiKey(encodeURIComponent(id));
}

// ------------------------------------------------------------- permissions

export type ScopeInfo = { scope: ApiKeyScope; label: string; description: string };

/** Plain-English meaning of each scope, in the order the form lists them. */
export const SCOPE_INFO: Record<ApiKeyScope, ScopeInfo> = {
  "*": {
    scope: "*",
    label: "Full access",
    description: "Every route this key's owner can reach, including admin routes.",
  },
  user: {
    scope: "user",
    label: "Account and dashboard",
    description: "Read your account, usage and logs, and manage your own keys.",
  },
  "emails:send": {
    scope: "emails:send",
    label: "Send email",
    description: "POST /api/emails",
  },
  "tasks:enqueue": {
    scope: "tasks:enqueue",
    label: "Queue tasks",
    description: "POST /api/tasks",
  },
  "ai:invoke": {
    scope: "ai:invoke",
    label: "Call AI models",
    description: "POST /api/ai/chat and /api/ai/chat/stream",
  },
  "workflows:run": {
    scope: "workflows:run",
    label: "Run workflows",
    description: "POST /api/workflows/:id/runs",
  },
  "services:invoke": {
    scope: "services:invoke",
    label: "Call outside services",
    description: "Any method on /api/services/<service>/...",
  },
};

export function scopeLabel(scope: string): string {
  return (SCOPE_INFO as Record<string, ScopeInfo | undefined>)[scope]?.label ?? scope;
}

/** Tenant owners and admins, and platform admins, may see every key in the tenant. */
export function canSeeAllKeys(session: AuthSession): boolean {
  return session.platformAdmin || session.tenant?.role === "owner" || session.tenant?.role === "admin";
}

/**
 * Scopes this session may put on a key, in display order. The form offers
 * Full access (*) to platform admins only; an API key session may only hand
 * out scopes it holds (the API enforces this when editing).
 */
export function grantableScopes(session: AuthSession): ApiKeyScope[] {
  const all = API_KEY_SCOPES.filter((scope) => scope !== "*" || session.platformAdmin);
  if (session.method !== "api_key" || session.scopes.includes("*")) return all;
  return all.filter((scope) => session.scopes.includes(scope));
}
