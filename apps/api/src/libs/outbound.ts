import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Guards outbound requests made on behalf of tenants (task webhooks) against
 * SSRF: the target must resolve only to public addresses, so a tenant cannot
 * reach cluster services, cloud metadata endpoints or loopback.
 */
export class BlockedDestinationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedDestinationError";
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const value = ipv4ToInt(ip);
    return PRIVATE_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (value & mask) === (ipv4ToInt(base) & mask);
    });
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower);
  }
  return true;
}

type Resolver = (host: string) => Promise<Array<{ address: string }>>;
let resolver: Resolver = (host) => lookup(host, { all: true, verbatim: true });

export function useOutboundResolverForTests(next: Resolver | null): void {
  resolver = next ?? ((host) => lookup(host, { all: true, verbatim: true }));
}

export async function assertPublicUrl(rawUrl: string): Promise<void> {
  const url = new URL(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new BlockedDestinationError(`Destination host "${host}" is not allowed`);
  }
  const addresses = isIP(host) ? [{ address: host }] : await resolver(host);
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new BlockedDestinationError(`Destination host "${host}" resolves to a private address`);
  }
}

/** Same check for a bare host name (SMTP servers have no URL). */
export function assertPublicHost(host: string): Promise<void> {
  return assertPublicUrl(`https://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}/`);
}

/**
 * Tenant-supplied provider destinations (SMTP host, Resend endpoint) must be
 * public. The default tenant keeps its in-cluster providers.
 */
export async function assertProviderDestination(
  tenantId: string,
  defaultTenantId: string,
  config: { host?: string; endpoint?: string },
): Promise<void> {
  if (tenantId === defaultTenantId) return;
  if (config.host) await assertPublicHost(config.host);
  if (config.endpoint) await assertPublicUrl(config.endpoint);
}
