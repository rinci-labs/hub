import { isIP } from "node:net";
import { AppError, ErrorCode, ErrorResponses } from "../../libs/errors";

/**
 * Minimal Cloudflare API v4 client for the setup wizard.
 *
 * Endpoints, parameters and fields were checked against Cloudflare's API
 * reference (developers.cloudflare.com/api) on 2026-12-11, from the pages
 * only; no call was made to the live API. Points the reference did not settle
 * are marked [unverified: ...] where they are used.
 *
 * The token is sent only in the Authorization header and never appears in
 * URLs, errors or logs.
 */
export const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
/** Cloudflare's trace endpoint; its `ip=` line is the caller's public address. */
export const CLOUDFLARE_TRACE_URL = "https://1.1.1.1/cdn-cgi/trace";
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CfAccount {
  id: string;
  name: string;
}
export interface CfZone {
  id: string;
  name: string;
  status?: string;
  account?: { id: string; name?: string };
}
export interface CfTunnel {
  id: string;
  name: string;
  status?: string;
  config_src?: string;
  deleted_at?: string | null;
}
export interface CfDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
}
export interface CfTurnstileWidget {
  sitekey: string;
  name: string;
  domains: string[];
  mode?: string;
  /** Only in the create and get-one responses, not in the list. */
  secret?: string;
}

interface Envelope<T> {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
  result_info?: { page?: number; per_page?: number; total_pages?: number; total_count?: number; count?: number };
}

/** 502 for Cloudflare being down, rate limiting us or answering garbage. */
export function cloudflareUpstreamError(message: string): AppError {
  return new AppError(ErrorCode.SERVICE_UNAVAILABLE, 502, message);
}

function describeErrors(errors: Envelope<unknown>["errors"]): string {
  const parts = (errors ?? [])
    .map((error) => {
      const message = typeof error?.message === "string" ? error.message.trim() : "";
      if (!message) return "";
      return typeof error.code === "number" ? `${message} (code ${error.code})` : message;
    })
    .filter(Boolean);
  return parts.join("; ").slice(0, 500);
}

/**
 * Maps a failed Cloudflare answer: the request or the token was refused
 * (4xx other than 429) -> 400 with Cloudflare's message; Cloudflare failing
 * or rate limiting (5xx, 429) -> 502.
 */
export function cloudflareError(status: number, body: Envelope<unknown> | null): AppError {
  const detail = describeErrors(body?.errors) || `HTTP ${status}`;
  if (status >= 400 && status < 500 && status !== 429) {
    return ErrorResponses.validationError(`Cloudflare refused the request: ${detail}`);
  }
  return cloudflareUpstreamError(`Cloudflare API error: ${detail}`);
}

export class CloudflareClient {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(token: string, options: { fetch?: FetchLike; baseUrl?: string } = {}) {
    this.token = token;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.baseUrl = options.baseUrl ?? CLOUDFLARE_API_BASE;
  }

  private async request<T>(
    method: string,
    path: string,
    options: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
  ): Promise<Envelope<T>> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: "application/json",
    };
    if (options.body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error",
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "could not be reached";
      throw cloudflareUpstreamError(`Cloudflare API ${reason}`);
    }

    let body: Envelope<T> | null = null;
    try {
      body = (await response.json()) as Envelope<T>;
    } catch {
      body = null;
    }
    if (!response.ok || !body || body.success === false) {
      if (response.ok && !body) throw cloudflareUpstreamError("Cloudflare API returned an unreadable answer");
      throw cloudflareError(response.ok ? 400 : response.status, body);
    }
    return body;
  }

  private async result<T>(method: string, path: string, options?: Parameters<CloudflareClient["request"]>[2]) {
    const body = await this.request<T>(method, path, options);
    if (body.result === undefined || body.result === null) {
      throw cloudflareUpstreamError("Cloudflare API returned no result");
    }
    return body.result;
  }

  /** Follows `page`/`per_page` until every item is read (at most MAX_PAGES pages). */
  private async list<T>(path: string, query: Record<string, string | number | boolean | undefined>, perPage: number) {
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = await this.request<T[]>("GET", path, { query: { ...query, page, per_page: perPage } });
      const batch = Array.isArray(body.result) ? body.result : [];
      items.push(...batch);
      const info = body.result_info;
      const totalPages = info?.total_pages ?? (info?.total_count !== undefined ? Math.ceil(info.total_count / perPage) : undefined);
      if (batch.length < perPage || (totalPages !== undefined && page >= totalPages)) break;
    }
    return items;
  }

  /** GET /user/tokens/verify. Status is "active", "disabled" or "expired". */
  verifyToken() {
    // [unverified: account-owned API tokens may need /accounts/{account_id}/tokens/verify instead;
    // the reference page documents only /user/tokens/verify]
    return this.result<{ id: string; status: string; expires_on?: string }>("GET", "/user/tokens/verify");
  }

  /** GET /accounts (per_page max 50). */
  listAccounts() {
    return this.list<CfAccount>("/accounts", {}, 50);
  }

  /** GET /zones?account.id= (per_page max 50). */
  listZones(accountId?: string) {
    return this.list<CfZone>("/zones", { "account.id": accountId }, 50);
  }

  /** GET /accounts/{account_id}/cfd_tunnel?name=&is_deleted=false */
  async findTunnelsByName(accountId: string, name: string) {
    const tunnels = await this.list<CfTunnel>(
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`,
      { name, is_deleted: false },
      100,
    );
    // [unverified: whether `name` is an exact match]; filter here to be sure.
    return tunnels.filter((tunnel) => tunnel.name === name && !tunnel.deleted_at);
  }

  /** POST /accounts/{account_id}/cfd_tunnel with config_src "cloudflare" (remotely managed). */
  createTunnel(accountId: string, name: string) {
    return this.result<CfTunnel>("POST", `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`, {
      body: { name, config_src: "cloudflare" },
    });
  }

  /** GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/token; `result` is the token string. */
  async getTunnelToken(accountId: string, tunnelId: string): Promise<string> {
    const token = await this.result<unknown>(
      "GET",
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`,
    );
    if (typeof token !== "string" || !token) throw cloudflareUpstreamError("Cloudflare API returned no tunnel token");
    return token;
  }

  /**
   * PUT /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations: route
   * the hostname to `service` and answer 404 for everything else.
   */
  putTunnelIngress(accountId: string, tunnelId: string, hostname: string, service: string) {
    // [unverified: the API reference marks `hostname` as required on every ingress rule; the
    // catch-all rule without one follows cloudflared's ingress documentation, which requires
    // the last rule to match everything]
    return this.result<unknown>(
      "PUT",
      `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      { body: { config: { ingress: [{ hostname, service }, { service: "http_status:404" }] } } },
    );
  }

  /** GET /zones/{zone_id}/dns_records?name= (`name` is an alias for `name.exact`). */
  async listDnsRecords(zoneId: string, name: string) {
    const records = await this.list<CfDnsRecord>(`/zones/${encodeURIComponent(zoneId)}/dns_records`, { name }, 100);
    return records.filter((record) => record.name.toLowerCase() === name.toLowerCase());
  }

  /** POST /zones/{zone_id}/dns_records. `ttl: 1` means automatic. */
  createDnsRecord(zoneId: string, record: { type: string; name: string; content: string; proxied: boolean }) {
    return this.result<CfDnsRecord>("POST", `/zones/${encodeURIComponent(zoneId)}/dns_records`, {
      body: { ...record, ttl: 1 },
    });
  }

  /** PATCH /zones/{zone_id}/dns_records/{dns_record_id} */
  updateDnsRecord(
    zoneId: string,
    recordId: string,
    record: { type: string; name: string; content: string; proxied: boolean },
  ) {
    return this.result<CfDnsRecord>(
      "PATCH",
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
      { body: { ...record, ttl: 1 } },
    );
  }

  /** GET /accounts/{account_id}/challenges/widgets (per_page 5..1000). The list has no secrets. */
  listTurnstileWidgets(accountId: string) {
    return this.list<CfTurnstileWidget>(`/accounts/${encodeURIComponent(accountId)}/challenges/widgets`, {}, 1000);
  }

  /** GET /accounts/{account_id}/challenges/widgets/{sitekey}, which includes `secret`. */
  getTurnstileWidget(accountId: string, siteKey: string) {
    return this.result<CfTurnstileWidget>(
      "GET",
      `/accounts/${encodeURIComponent(accountId)}/challenges/widgets/${encodeURIComponent(siteKey)}`,
    );
  }

  /** POST /accounts/{account_id}/challenges/widgets; the answer has `sitekey` and `secret`. */
  createTurnstileWidget(accountId: string, widget: { name: string; domains: string[]; mode: "managed" }) {
    return this.result<CfTurnstileWidget>("POST", `/accounts/${encodeURIComponent(accountId)}/challenges/widgets`, {
      body: widget,
    });
  }
}

/**
 * This server's public address as Cloudflare sees it, from the `ip=` line of
 * https://1.1.1.1/cdn-cgi/trace.
 * [unverified: the trace endpoint's format is not in Cloudflare's API reference;
 * it is a plain-text `key=value` list in practice]
 */
export async function detectPublicIp(fetchImpl: FetchLike = (input, init) => fetch(input, init)): Promise<string> {
  let text: string;
  try {
    const response = await fetchImpl(CLOUDFLARE_TRACE_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch {
    throw cloudflareUpstreamError("Could not detect this server's public IP address; send `ip` instead");
  }
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith("ip="));
  const ip = line?.slice(3).trim() ?? "";
  if (!isIP(ip)) throw cloudflareUpstreamError("Could not detect this server's public IP address; send `ip` instead");
  return ip;
}
