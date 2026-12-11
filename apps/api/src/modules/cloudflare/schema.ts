import { z } from "zod";

const IdName = z.object({ id: z.string(), name: z.string() });

export const CloudflareModel = {
  status: z.object({
    connected: z.boolean(),
    account: IdName.nullable(),
    zone: IdName.nullable(),
    hostname: z.string().nullable(),
    tunnel: z.object({ id: z.string(), name: z.string(), status: z.string() }).nullable(),
    dns: z.object({ id: z.string(), type: z.string(), content: z.string(), proxied: z.boolean() }).nullable(),
    turnstile: z.object({ siteKey: z.string() }).nullable(),
    tunnelTokenWritten: z.boolean(),
    publicUrl: z.string(),
    publicUrlMatchesHostname: z.boolean(),
    nextSteps: z.array(z.string()),
  }),

  // A plain string: length and characters are checked in the service, so a
  // validation error never echoes the submitted token.
  tokenBody: z.object({ apiToken: z.string() }),

  tokenResponse: z.object({
    accounts: z.array(IdName),
    zones: z.array(z.object({ id: z.string(), name: z.string(), accountId: z.string().nullable() })),
  }),

  targetBody: z.object({
    accountId: z.string().trim().regex(/^[A-Za-z0-9]{1,64}$/, "Not a Cloudflare account id"),
    zoneId: z.string().trim().regex(/^[A-Za-z0-9]{1,64}$/, "Not a Cloudflare zone id"),
    hostname: z.string().trim().min(1).max(253),
  }),

  dnsBody: z.object({
    /** IPv4 gives an A record, IPv6 an AAAA record. Detected when omitted. */
    ip: z.string().trim().min(1).max(64).optional(),
    /** Proxy through Cloudflare (default true). */
    proxied: z.boolean().optional(),
  }),
};

export type CloudflareStatus = z.infer<typeof CloudflareModel.status>;
export type CloudflareTargetBody = z.infer<typeof CloudflareModel.targetBody>;
export type CloudflareDnsBody = z.infer<typeof CloudflareModel.dnsBody>;
