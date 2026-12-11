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
    const words = ipv6Words(ip);
    if (!words) return true;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];
    const embeddedV4 = (high: number, low: number) =>
      isPrivateAddress(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
    const zeroPrefix = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0;
    // :: and ::1
    if (zeroPrefix && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true;
    // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d, in any
    // spelling: the URL parser rewrites "::ffff:127.0.0.1" as "::ffff:7f00:1".
    if (zeroPrefix && (w5 === 0xffff || w5 === 0)) return embeddedV4(w6, w7);
    // NAT64 64:ff9b::/96 carries an IPv4 address in its last 32 bits.
    if (w0 === 0x64 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return embeddedV4(w6, w7);
    // 6to4 2002::/16 carries one in bits 16-47.
    if (w0 === 0x2002) return embeddedV4(w1, w2);
    // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8.
    if ((w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0 || (w0 & 0xff00) === 0xff00) {
      return true;
    }
    return false;
  }
  return true;
}

/** An IPv6 address as its eight 16-bit words, or null when it is not one. */
function ipv6Words(ip: string): number[] | null {
  let address = ip.toLowerCase().split("%")[0] ?? "";
  // A trailing dotted IPv4 part becomes two words.
  const dotted = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1] && dotted[2]) {
    const v4 = ipv4ToInt(dotted[2]);
    address = `${dotted[1]}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const words = parts.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : Number.NaN));
  return words.length === 8 && words.every((word) => Number.isInteger(word)) ? words : null;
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
