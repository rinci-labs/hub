import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { env } from "../../config/env";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { isPrivateAddress } from "../../libs/outbound";
import { SecretBoxError } from "../../libs/secrets";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { requireAdminSession } from "../settings/service";
import { AuthSettingsStore } from "../settings/store";
import { setStoredTurnstileKeys } from "../settings/turnstile-keys";
import { isValidDomain, normalizeDomain } from "../tenants/policy";
import { CloudflareClient, detectPublicIp, type CfDnsRecord, type FetchLike } from "./client";
import { CloudflareRepository, type CloudflareState } from "./repository";
import type { CloudflareDnsBody, CloudflareStatus, CloudflareTargetBody } from "./schema";

/** Where the tunnel sends traffic: the `web` service (Caddy) of compose.yaml. */
export const TUNNEL_ORIGIN_SERVICE = "http://web:8080";
/**
 * Applies changed .env values and starts cloudflared, which compose.yaml runs
 * only with the `tunnel` profile (or COMPOSE_PROFILES=tunnel in .env).
 */
const COMPOSE_TUNNEL_UP = "docker compose --profile tunnel up -d";
/** Applies changed .env values with Caddy serving HTTPS for the hostname. */
const COMPOSE_TLS_UP = "docker compose -f compose.yaml -f compose.tls.yaml up -d";

const ADMIN_ONLY = "Cloudflare setup needs a signed-in platform admin, not an API key";

let fetchOverride: FetchLike | undefined;

/** Tests replace every outbound call (Cloudflare API and IP detection) with a stub. */
export function useCloudflareFetchForTests(next: FetchLike | undefined): void {
  fetchOverride = next;
}

function client(token: string): CloudflareClient {
  return new CloudflareClient(token, fetchOverride ? { fetch: fetchOverride } : {});
}

/** `hub.example.com` -> `hub-example-com`. */
export function hostnameSlug(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function tunnelNameFor(hostname: string): string {
  return `rinci-hub-${hostnameSlug(hostname)}`;
}

export function widgetNameFor(hostname: string): string {
  return `rinci-hub-${hostnameSlug(hostname)}`;
}

function validateToken(raw: string): string {
  const token = raw.trim();
  if (token.length < 20 || token.length > 400 || !/^[A-Za-z0-9._~+/=-]+$/.test(token)) {
    throw ErrorResponses.validationError("This does not look like a Cloudflare API token");
  }
  return token;
}

function storedToken(state: CloudflareState): string {
  if (!state.apiToken) throw ErrorResponses.validationError("Connect a Cloudflare API token first");
  try {
    return CloudflareRepository.decryptToken(state.apiToken);
  } catch (error) {
    if (error instanceof SecretBoxError) {
      throw ErrorResponses.validationError("The stored Cloudflare token cannot be read; connect the token again");
    }
    throw error;
  }
}

function requireTarget(state: CloudflareState) {
  if (!state.account || !state.zone || !state.hostname) {
    throw ErrorResponses.validationError("Choose the account, zone and hostname first");
  }
  return { account: state.account, zone: state.zone, hostname: state.hostname };
}

async function audit(auth: AuthContext, action: string, metadata: Record<string, unknown>): Promise<void> {
  logger.info({ action: `cloudflare_${action}`, userId: auth.user.id, ...metadata }, "Cloudflare setup changed");
  await AuthRepository.safe(
    AuthRepository.recordLog({
      level: "info",
      message: `platform.cloudflare_${action}`,
      userId: auth.user.id,
      metadata: { ...metadata, method: auth.method },
    }),
    undefined,
  );
}

async function save(auth: AuthContext, change: (state: CloudflareState) => CloudflareState): Promise<CloudflareState> {
  // Re-read so a step does not undo another step saved meanwhile.
  const next = change(await CloudflareRepository.read());
  await CloudflareRepository.write(next, auth.user.id ?? null);
  return next;
}

async function tunnelTokenWritten(): Promise<boolean> {
  try {
    const info = await stat(env.CLOUDFLARE_TUNNEL_TOKEN_FILE);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Writes the token atomically (temp file + rename) with mode 0600, creating the
 * directory with mode 0700 if missing. The api image owns the directory; the
 * cloudflared container runs as the same uid (1000), so it can read the file.
 */
async function writeTunnelToken(token: string): Promise<void> {
  const path = env.CLOUDFLARE_TUNNEL_TOKEN_FILE;
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temp, token, { mode: 0o600 });
    await chmod(temp, 0o600); // in case the file existed with other permissions
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    const code = (error as NodeJS.ErrnoException)?.code ?? "error";
    throw ErrorResponses.internalError(
      `Could not write the tunnel token to ${path} (${code}); check CLOUDFLARE_TUNNEL_TOKEN_FILE and its directory's permissions`,
    );
  }
}

function publicUrlMatches(hostname: string | undefined): boolean {
  if (!hostname) return false;
  try {
    const url = new URL(env.BETTER_AUTH_URL);
    return url.protocol === "https:" && url.hostname === hostname && url.port === "";
  } catch {
    return false;
  }
}

function nextSteps(state: CloudflareState, matches: boolean): string[] {
  const steps: string[] = [];
  const direct = Boolean(state.dns && state.dns.type !== "CNAME");
  if (state.hostname && !matches) {
    steps.push(`PUBLIC_URL=https://${state.hostname}`);
    if (direct) {
      // Direct DNS: Caddy serves HTTPS for the hostname itself.
      steps.push(`SITE_ADDRESS=${state.hostname}`);
      steps.push(COMPOSE_TLS_UP);
    } else {
      steps.push(COMPOSE_TUNNEL_UP);
    }
  } else if (state.tunnel && !direct && state.tunnel.status !== "healthy") {
    // The URL is right but Cloudflare had not seen cloudflared connected when the tunnel step ran.
    steps.push(COMPOSE_TUNNEL_UP);
  }
  if (state.turnstile && env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY) {
    steps.push(
      "Remove TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY from .env to use the Turnstile widget created here (env keys win)",
    );
  }
  return steps;
}

async function view(state?: CloudflareState): Promise<CloudflareStatus> {
  const current = state ?? (await CloudflareRepository.read());
  const matches = publicUrlMatches(current.hostname);
  return {
    connected: Boolean(current.apiToken),
    account: current.account ? { id: current.account.id, name: current.account.name } : null,
    zone: current.zone ? { id: current.zone.id, name: current.zone.name } : null,
    hostname: current.hostname ?? null,
    tunnel: current.tunnel ? { id: current.tunnel.id, name: current.tunnel.name, status: current.tunnel.status } : null,
    dns: current.dns
      ? { id: current.dns.id, type: current.dns.type, content: current.dns.content, proxied: current.dns.proxied }
      : null,
    turnstile: current.turnstile ? { siteKey: current.turnstile.siteKey } : null,
    tunnelTokenWritten: await tunnelTokenWritten(),
    publicUrl: env.BETTER_AUTH_URL,
    publicUrlMatchesHostname: matches,
    nextSteps: nextSteps(current, matches),
  };
}

function dnsSummary(record: CfDnsRecord) {
  return {
    id: record.id,
    type: record.type,
    name: record.name,
    content: record.content,
    proxied: Boolean(record.proxied),
  };
}

/** Creates the record, or updates the single existing one of that type if it differs. */
async function upsertRecord(
  cf: CloudflareClient,
  zoneId: string,
  existing: CfDnsRecord[],
  wanted: { type: string; name: string; content: string; proxied: boolean },
): Promise<{ record: CfDnsRecord; action: "created" | "updated" | "unchanged" }> {
  const same = existing.filter((record) => record.type === wanted.type);
  if (same.length > 1) {
    throw ErrorResponses.conflict(
      `${wanted.name} has ${same.length} ${wanted.type} records; remove the extra ones in Cloudflare and try again`,
    );
  }
  const [current] = same;
  if (!current) return { record: await cf.createDnsRecord(zoneId, wanted), action: "created" };
  if (current.content.toLowerCase() === wanted.content.toLowerCase() && Boolean(current.proxied) === wanted.proxied) {
    return { record: current, action: "unchanged" };
  }
  return { record: await cf.updateDnsRecord(zoneId, current.id, wanted), action: "updated" };
}

export const CloudflareSetupService = {
  async status(auth: AuthContext): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    return view();
  },

  /** Verify the token, store it encrypted, and list what it can reach. */
  async connect(auth: AuthContext, rawToken: string) {
    requireAdminSession(auth, ADMIN_ONLY);
    const token = validateToken(rawToken);
    const cf = client(token);
    const verified = await cf.verifyToken();
    if (verified.status !== "active") {
      throw ErrorResponses.validationError(`The Cloudflare token is ${verified.status}, not active`);
    }
    const accounts = await cf.listAccounts();
    const zones = await cf.listZones();
    const ciphertext = CloudflareRepository.encryptToken(token);
    await save(auth, (state) => ({ ...state, apiToken: ciphertext }));
    await audit(auth, "token_connected", { accounts: accounts.length, zones: zones.length });
    return {
      accounts: accounts.map((account) => ({ id: account.id, name: account.name })),
      zones: zones.map((zone) => ({ id: zone.id, name: zone.name, accountId: zone.account?.id ?? null })),
    };
  },

  /** Choose the account, zone and hostname (the zone apex or a name under it). */
  async setTarget(auth: AuthContext, body: CloudflareTargetBody): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    const hostname = normalizeDomain(body.hostname);
    if (!isValidDomain(hostname)) throw ErrorResponses.validationError("The hostname is not a valid domain name");
    const state = await CloudflareRepository.read();
    const cf = client(storedToken(state));
    const accounts = await cf.listAccounts();
    const account = accounts.find((item) => item.id === body.accountId);
    if (!account) throw ErrorResponses.validationError("The token cannot reach this Cloudflare account");
    const zones = await cf.listZones(account.id);
    const zone = zones.find((item) => item.id === body.zoneId);
    if (!zone) throw ErrorResponses.validationError("This zone is not in the chosen Cloudflare account");
    const zoneName = zone.name.toLowerCase();
    if (hostname !== zoneName && !hostname.endsWith(`.${zoneName}`)) {
      throw ErrorResponses.validationError(`The hostname must be ${zoneName} or a name under it`);
    }

    const next = await save(auth, (current) => {
      const moved = current.hostname !== hostname || current.zone?.id !== zone.id || current.account?.id !== account.id;
      return {
        ...current,
        account: { id: account.id, name: account.name },
        zone: { id: zone.id, name: zone.name },
        hostname,
        // The tunnel and the record belong to the previous hostname.
        tunnel: moved ? undefined : current.tunnel,
        dns: moved ? undefined : current.dns,
      };
    });
    await audit(auth, "target_set", { accountId: account.id, zoneId: zone.id, hostname });
    return view(next);
  },

  /**
   * Create or reuse the tunnel, route the hostname to the web service, point a
   * proxied CNAME at the tunnel and write the tunnel token for cloudflared.
   */
  async setupTunnel(auth: AuthContext): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    const state = await CloudflareRepository.read();
    const cf = client(storedToken(state));
    const { account, zone, hostname } = requireTarget(state);
    const name = tunnelNameFor(hostname);

    // DNS conflicts first, before anything is created.
    const records = await cf.listDnsRecords(zone.id, hostname);
    const conflicting = records.filter((record) => record.type === "A" || record.type === "AAAA");
    if (conflicting.length > 0) {
      const types = [...new Set(conflicting.map((record) => record.type))].join(" and ");
      throw ErrorResponses.conflict(
        `${hostname} already has ${types} records; a tunnel needs a CNAME there. Delete them in Cloudflare and try again`,
      );
    }

    const [found] = await cf.findTunnelsByName(account.id, name);
    if (found?.config_src && found.config_src !== "cloudflare") {
      throw ErrorResponses.conflict(
        `Tunnel ${name} exists but is configured locally; delete it in Cloudflare or configure it there`,
      );
    }
    const tunnel = found ?? (await cf.createTunnel(account.id, name));
    const reused = Boolean(found);

    await cf.putTunnelIngress(account.id, tunnel.id, hostname, TUNNEL_ORIGIN_SERVICE);
    const { record, action } = await upsertRecord(cf, zone.id, records, {
      type: "CNAME",
      name: hostname,
      content: `${tunnel.id}.cfargotunnel.com`,
      proxied: true,
    });
    await writeTunnelToken(await cf.getTunnelToken(account.id, tunnel.id));

    const next = await save(auth, (current) => ({
      ...current,
      tunnel: { id: tunnel.id, name: tunnel.name, status: tunnel.status ?? "inactive" },
      dns: dnsSummary(record),
    }));
    await audit(auth, "tunnel_configured", {
      tunnelId: tunnel.id,
      tunnelName: tunnel.name,
      reused,
      hostname,
      dnsRecordId: record.id,
      dns: action,
      tokenFile: env.CLOUDFLARE_TUNNEL_TOKEN_FILE,
    });
    return view(next);
  },

  /** Point an A (IPv4) or AAAA (IPv6) record at this server, without a tunnel. */
  async setupDns(auth: AuthContext, body: CloudflareDnsBody): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    const state = await CloudflareRepository.read();
    const cf = client(storedToken(state));
    const { zone, hostname } = requireTarget(state);

    const ip = body.ip ?? (await detectPublicIp(fetchOverride));
    const version = isIP(ip);
    if (version === 0) throw ErrorResponses.validationError("`ip` must be an IPv4 or IPv6 address");
    if (isPrivateAddress(ip)) throw ErrorResponses.validationError(`${ip} is not a public address`);
    const type = version === 4 ? "A" : "AAAA";
    const proxied = body.proxied ?? true;

    const records = await cf.listDnsRecords(zone.id, hostname);
    if (records.some((record) => record.type === "CNAME")) {
      throw ErrorResponses.conflict(
        `${hostname} has a CNAME record (the tunnel step creates one); delete it in Cloudflare before adding an ${type} record`,
      );
    }
    const { record, action } = await upsertRecord(cf, zone.id, records, { type, name: hostname, content: ip, proxied });

    const next = await save(auth, (current) => ({ ...current, dns: dnsSummary(record) }));
    await audit(auth, "dns_configured", { hostname, type, content: ip, proxied, dnsRecordId: record.id, dns: action });
    return view(next);
  },

  /**
   * Create or reuse a Turnstile widget for the hostname, store its keys
   * (secret encrypted) and switch the Turnstile sign-in setting on.
   */
  async setupTurnstile(auth: AuthContext): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    const state = await CloudflareRepository.read();
    const cf = client(storedToken(state));
    const { account, hostname } = requireTarget(state);
    const name = widgetNameFor(hostname);

    const widgets = await cf.listTurnstileWidgets(account.id);
    const named = widgets.filter((widget) => widget.name === name);
    const found = named.find((widget) => (widget.domains ?? []).map((d) => d.toLowerCase()).includes(hostname));
    if (!found && named.length > 0) {
      throw ErrorResponses.conflict(
        `Turnstile widget ${name} exists but does not allow ${hostname}; add the hostname to it in Cloudflare or delete it`,
      );
    }
    const widget = found
      ? await cf.getTurnstileWidget(account.id, found.sitekey)
      : await cf.createTurnstileWidget(account.id, { name, domains: [hostname], mode: "managed" });
    if (!widget.sitekey || !widget.secret) {
      throw ErrorResponses.internalError("Cloudflare did not return the Turnstile widget's keys");
    }
    const siteKey = widget.sitekey;
    const encrypted = CloudflareRepository.encryptTurnstileSecret(siteKey, widget.secret);

    const next = await save(auth, (current) => ({
      ...current,
      turnstile: { siteKey, secret: encrypted, name, hostname },
    }));
    // Applies in this process at once; other API processes pick it up with the settings refresh.
    setStoredTurnstileKeys({ siteKey, secretKey: widget.secret });
    const overrides = await AuthSettingsStore.storedOverrides();
    await AuthSettingsStore.save({ ...overrides, turnstile: true }, auth.user.id ?? null);
    await audit(auth, "turnstile_configured", { siteKey, widgetName: name, reused: Boolean(found), hostname });
    return view(next);
  },

  /** Forget the stored token. Tunnel, records and widget stay in Cloudflare. */
  async disconnect(auth: AuthContext): Promise<CloudflareStatus> {
    requireAdminSession(auth, ADMIN_ONLY);
    const next = await save(auth, (current) => {
      const { apiToken: _removed, ...rest } = current;
      return rest;
    });
    await audit(auth, "token_removed", {});
    return view(next);
  },
};
