import type { ResolvedServiceConfig } from "./catalog";

/** Thrown when a request path would leave the account's base URL. */
export class InvalidServicePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidServicePathError";
  }
}

/**
 * Join the caller's path onto the account's base URL. The result must stay
 * under the base URL: the caller picks a path, never a host.
 */
export function buildTargetUrl(baseUrl: string, path: string, search: string): URL {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanPath = path.replace(/^\/+/, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanPath);
  } catch {
    throw new InvalidServicePathError("The path is not valid URL encoding");
  }
  if (decoded.split(/[\\/]/).some((segment) => segment === ".." || segment === ".")) {
    throw new InvalidServicePathError("The path may not contain . or .. segments");
  }
  const target = new URL(`${base.origin}${basePath}/${cleanPath}`);
  target.search = search;
  if (target.origin !== base.origin || !target.pathname.startsWith(`${basePath}/`)) {
    throw new InvalidServicePathError("The path must stay under the service's base URL");
  }
  return target;
}

/**
 * Request headers that never reach the outside service: the caller's own hub
 * credentials, hop-by-hop headers, and anything that describes the caller's
 * network position.
 */
const BLOCKED_REQUEST_HEADERS = new Set([
  "authorization",
  "cookie",
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "accept-encoding",
  "origin",
  "referer",
  "forwarded",
  "via",
  "x-real-ip",
  "x-api-key",
  "x-tenant-id",
  "x-request-id",
]);

const BLOCKED_REQUEST_PREFIXES = ["x-forwarded-", "x-hub-", "proxy-", "cf-", "sec-"];

/** Copy the caller's headers and put the account's key in place. */
export function buildUpstreamRequest(
  incoming: Headers,
  target: URL,
  config: ResolvedServiceConfig,
  secret: string,
): { url: string; headers: Headers } {
  const headers = new Headers();
  incoming.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (BLOCKED_REQUEST_HEADERS.has(lower)) return;
    if (BLOCKED_REQUEST_PREFIXES.some((prefix) => lower.startsWith(prefix))) return;
    // The key's own header is set below, never taken from the caller.
    if (config.authType === "header" && lower === config.authName.toLowerCase()) return;
    headers.set(name, value);
  });

  const url = new URL(target);
  if (config.authType === "bearer") headers.set("authorization", `Bearer ${secret}`);
  else if (config.authType === "basic") headers.set("authorization", `Basic ${btoa(secret)}`);
  else if (config.authType === "header") headers.set(config.authName, secret);
  else url.searchParams.set(config.authName, secret);

  return { url: url.toString(), headers };
}

/** Response headers that are not passed back to the caller. */
const BLOCKED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "alt-svc",
  "strict-transport-security",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-expose-headers",
]);

export function filterResponseHeaders(upstream: Headers): Headers {
  const headers = new Headers();
  upstream.forEach((value, name) => {
    if (!BLOCKED_RESPONSE_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  });
  return headers;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether to try the next account after this answer.
 *
 * 401, 402, 403 and 429 mean this account was turned away before any work was
 * done (bad key, no credits, rate limited), so another account can take the
 * request whatever its method. A 5xx may come after the service already acted,
 * so only requests that are safe to repeat move on.
 */
export function shouldFailOver(method: string, status: number): boolean {
  if (status === 401 || status === 402 || status === 403 || status === 429) return true;
  return status >= 500 && SAFE_METHODS.has(method.toUpperCase());
}

/** How long an account sits out after an answer that says "not me, not now". */
export function cooldownMs(status: number, retryAfter: string | null, now = Date.now()): number {
  if (status === 429) {
    const seconds = Number(retryAfter);
    if (retryAfter && Number.isFinite(seconds)) return Math.min(Math.max(seconds, 1), 300) * 1000;
    const date = retryAfter ? Date.parse(retryAfter) : Number.NaN;
    if (Number.isFinite(date)) return Math.min(Math.max(date - now, 1000), 300_000);
    return 30_000;
  }
  if (status === 401 || status === 402 || status === 403) return 300_000;
  return 0;
}

/**
 * Accounts resting after a rate limit or a rejected key. Kept in this
 * process's memory: each API instance learns on its own, and a restart
 * forgets, which only costs one extra failed attempt per account.
 */
export class Cooldowns {
  private readonly until = new Map<string, number>();

  rest(accountId: string, ms: number, now = Date.now()): void {
    if (ms > 0) this.until.set(accountId, now + ms);
  }

  clear(accountId: string): void {
    this.until.delete(accountId);
  }

  isResting(accountId: string, now = Date.now()): boolean {
    const until = this.until.get(accountId);
    if (until === undefined) return false;
    if (until <= now) {
      this.until.delete(accountId);
      return false;
    }
    return true;
  }
}

export interface OrderableAccount {
  id: string;
  name: string;
  priority: number;
}

/**
 * The order accounts are tried in: lowest priority number first, and accounts
 * that share a priority take turns (`turn` rotates them) so their quotas drain
 * evenly. Resting accounts go last instead of being dropped: if every account
 * is resting, trying one beats failing outright.
 */
export function orderAccounts<T extends OrderableAccount>(
  accounts: T[],
  turn: number,
  isResting: (id: string) => boolean,
): T[] {
  const tiers = new Map<number, T[]>();
  for (const account of accounts) {
    const tier = tiers.get(account.priority) ?? [];
    tier.push(account);
    tiers.set(account.priority, tier);
  }
  const ordered: T[] = [];
  for (const priority of [...tiers.keys()].sort((a, b) => a - b)) {
    const tier = tiers.get(priority) ?? [];
    const offset = tier.length > 0 ? turn % tier.length : 0;
    ordered.push(...tier.slice(offset), ...tier.slice(0, offset));
  }
  return [...ordered.filter((account) => !isResting(account.id)), ...ordered.filter((account) => isResting(account.id))];
}
