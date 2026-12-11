/**
 * Client for the Cloudflare setup wizard (`/api/setup/cloudflare`, platform
 * admins only), built on a page's ApiClient: `cloudflareApi(client)` sends
 * the requests with the same auth headers, tenant and error messages.
 */
import type { KyInstance } from "ky";

import type { ApiClient } from "./api";

export type CloudflareAccount = { id: string; name: string };

export type CloudflareZone = { id: string; name: string };

export type CloudflareZoneChoice = CloudflareZone & { accountId: string };

export type CloudflareTunnel = { id: string; name: string; status: string };

export type CloudflareDnsRecord = { id: string; type: string; content: string; proxied: boolean };

export type CloudflareTurnstile = { siteKey: string };

/** GET /api/setup/cloudflare. */
export type CloudflareSetupStatus = {
  connected: boolean;
  account: CloudflareAccount | null;
  zone: CloudflareZone | null;
  hostname: string | null;
  tunnel: CloudflareTunnel | null;
  dns: CloudflareDnsRecord | null;
  turnstile: CloudflareTurnstile | null;
  /** The tunnel token was written where cloudflared reads it. */
  tunnelTokenWritten: boolean;
  /** The install's current public URL (from its environment). */
  publicUrl: string;
  publicUrlMatchesHostname: boolean;
  /** `.env` lines and commands to run, in order. */
  nextSteps: string[];
};

/** POST /api/setup/cloudflare/token: what the token can see. */
export type CloudflareTokenResult = {
  accounts: CloudflareAccount[];
  zones: CloudflareZoneChoice[];
};

export type CloudflareTargetInput = { accountId: string; zoneId: string; hostname: string };

export type CloudflareDnsInput = { ip?: string; proxied?: boolean };

/** The wizard's calls. */
export type CloudflareApi = {
  /** Current state of the Cloudflare setup. */
  cloudflareSetup(): Promise<CloudflareSetupStatus>;
  /** Check and store an API token (encrypted); returns its accounts and zones. */
  connectCloudflare(apiToken: string): Promise<CloudflareTokenResult>;
  /** Pick the account, zone and hostname the hub is published on. */
  setCloudflareTarget(input: CloudflareTargetInput): Promise<unknown>;
  /** Create (or reuse) the tunnel and write its token for cloudflared. */
  createCloudflareTunnel(): Promise<unknown>;
  /** Point the hostname at this server with a DNS record. */
  createCloudflareDns(input: CloudflareDnsInput): Promise<unknown>;
  /** Create the Turnstile widget for the hostname. */
  createCloudflareTurnstile(): Promise<unknown>;
  /** Delete the stored API token. */
  disconnectCloudflare(): Promise<unknown>;
};

export const cloudflareMethods = [
  "cloudflareSetup",
  "connectCloudflare",
  "setCloudflareTarget",
  "createCloudflareTunnel",
  "createCloudflareDns",
  "createCloudflareTurnstile",
  "disconnectCloudflare",
] as const satisfies ReadonlyArray<keyof CloudflareApi>;

/**
 * ApiClient keeps its ky instance and error handling private. TypeScript's
 * `private` is compile time only, so the calls reach them through a cast
 * instead of duplicating the auth headers and error messages.
 */
type Internals = {
  client: KyInstance;
  json<T>(request: Promise<Response>): Promise<T>;
};

const base = "setup/cloudflare";

/**
 * The Cloudflare calls for `client`. A client that already has them (the
 * test fakes add mocks for each) is used as is.
 */
export function cloudflareApi(client: ApiClient): CloudflareApi {
  const own = client as unknown as Partial<CloudflareApi>;
  if (cloudflareMethods.every((name) => typeof own[name] === "function")) return own as CloudflareApi;

  const internals = client as unknown as Internals;
  /** Like ApiClient's json(), but an empty body (204) resolves to null. */
  const send = <T>(request: (ky: KyInstance) => Promise<Response>): Promise<T> =>
    internals.json<T>(
      request(internals.client).then(async (response) => {
        const text = await response.clone().text();
        return text ? response : new Response("null", { status: response.status });
      }),
    );

  return {
    cloudflareSetup: () => send<CloudflareSetupStatus>((ky) => ky.get(base)),
    connectCloudflare: (apiToken) =>
      send<CloudflareTokenResult>((ky) => ky.post(`${base}/token`, { json: { apiToken } })),
    setCloudflareTarget: (input) => send<unknown>((ky) => ky.post(`${base}/target`, { json: input })),
    createCloudflareTunnel: () => send<unknown>((ky) => ky.post(`${base}/tunnel`)),
    createCloudflareDns: (input) => send<unknown>((ky) => ky.post(`${base}/dns`, { json: input })),
    createCloudflareTurnstile: () => send<unknown>((ky) => ky.post(`${base}/turnstile`)),
    disconnectCloudflare: () => send<unknown>((ky) => ky.delete(`${base}/token`)),
  };
}
