import { z } from "zod";
import { SLUG_PATTERN } from "./policy";
import { EmailProviderTypeSchema, type EmailProviderType } from "../../config/env.shared";
import { SMTP_TLS_MODES } from "../../config/smtp";
import { AWS_REGION_PATTERN } from "../../config/ses";
import { parseAcsEndpoint } from "../../config/acs";

const TenantRoleSchema = z.enum(["owner", "admin", "member"]);
const ProviderTypeSchema = EmailProviderTypeSchema;

const TenantSettingsSchema = z
  .object({
    requestsPerMinute: z.number().int().min(1).max(100_000).optional(),
    emailsPerMinute: z.number().int().min(1).max(100_000).optional(),
    allowPlatformProviders: z.boolean().optional(),
    enforceVerifiedDomains: z.boolean().optional(),
    allowAdhocSmtp: z.boolean().optional(),
    allowPlatformAi: z.boolean().optional(),
    aiRequestsPerMinute: z.number().int().min(1).max(100_000).optional(),
    serviceRequestsPerMinute: z.number().int().min(1).max(100_000).optional(),
    aiTokensPerDay: z.number().int().min(0).max(10_000_000_000).optional(),
  })
  .strict();

const TenantSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  status: z.enum(["active", "suspended"]),
  settings: TenantSettingsSchema,
  role: TenantRoleSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const MemberSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  status: z.enum(["active", "disabled"]),
  role: TenantRoleSchema,
  apiKeyCount: z.number(),
  joinedAt: z.string().datetime(),
  lastSeenAt: z.string().datetime().nullable(),
});

const DomainSchema = z.object({
  id: z.string(),
  domain: z.string(),
  status: z.enum(["pending", "verified"]),
  verifiedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  verification: z.object({
    type: z.literal("TXT"),
    name: z.string(),
    value: z.string(),
  }),
});

const ProviderConfigSchema = z
  .object({
    host: z.string().min(1).max(253).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    user: z.string().min(1).max(320).optional(),
    tls: z.enum(SMTP_TLS_MODES).optional(),
    endpoint: z.string().url().optional(),
    region: z.string().min(1).max(32).optional(),
    accessKeyId: z.string().min(1).max(128).optional(),
    configurationSet: z.string().min(1).max(64).optional(),
    defaultFrom: z.string().min(3).max(320).optional(),
  })
  .strict();

type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

const SMTP_ONLY_FIELDS = ["host", "port", "user", "tls"] as const;
const SES_ONLY_FIELDS = ["region", "accessKeyId", "configurationSet"] as const;

function presentFields(config: ProviderConfig, fields: readonly (keyof ProviderConfig)[]): string[] {
  return fields.filter((field) => config[field] !== undefined);
}

/**
 * Checks that a provider config has the fields its type needs, and none
 * that belong to another type. Returns an error message or null.
 */
const SIMPLE_EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** True when the value holds an email address, bare or as "Name <address>". */
function hasEmailAddress(value: string | undefined): boolean {
  if (!value) return false;
  const address = /<([^<>]+)>\s*$/.exec(value)?.[1] ?? value;
  return SIMPLE_EMAIL.test(address.trim());
}

const NEEDS_SENDER =
  "needs config.defaultFrom, an address on a verified sender domain, used as the From of test sends and of emails sent without one";

export function providerConfigError(type: EmailProviderType, config: ProviderConfig): string | null {
  if (config.defaultFrom !== undefined && !hasEmailAddress(config.defaultFrom)) {
    return "config.defaultFrom must be an email address, for example noreply@example.com";
  }
  if (type === "smtp" || type === "zoho") {
    if (!config.host || !config.port || !config.user) {
      return "SMTP providers need config.host, config.port and config.user";
    }
    // Without a default sender the From falls back to the login, which only
    // works when the login is an address (not SendGrid's "apikey" or a token).
    if (!config.defaultFrom && !hasEmailAddress(config.user)) {
      return `This SMTP login is not an email address, so the provider ${NEEDS_SENDER}`;
    }
    const foreign = presentFields(config, [...SES_ONLY_FIELDS]);
    return foreign.length ? `SMTP providers do not use config.${foreign.join(", config.")}` : null;
  }
  if (type === "ses") {
    if (!config.region || !AWS_REGION_PATTERN.test(config.region)) {
      return "SES providers need config.region, for example us-east-1";
    }
    if (!config.accessKeyId) return "SES providers need config.accessKeyId";
    if (!config.defaultFrom) return `SES providers ${NEEDS_SENDER}`;
    const foreign = presentFields(config, [...SMTP_ONLY_FIELDS, "endpoint"]);
    return foreign.length ? `SES providers do not use config.${foreign.join(", config.")}` : null;
  }
  if (type === "acs") {
    if (!config.endpoint || !parseAcsEndpoint(config.endpoint)) {
      return "ACS providers need config.endpoint as https://<name>.communication.azure.com";
    }
    if (!config.defaultFrom) return `ACS providers ${NEEDS_SENDER}`;
    const foreign = presentFields(config, [...SMTP_ONLY_FIELDS, ...SES_ONLY_FIELDS]);
    return foreign.length ? `ACS providers do not use config.${foreign.join(", config.")}` : null;
  }
  // resend: endpoint is optional; the API key is the secret.
  if (!config.defaultFrom) return `Resend providers ${NEEDS_SENDER}`;
  const foreign = presentFields(config, ["tls", ...SES_ONLY_FIELDS]);
  return foreign.length ? `Resend providers do not use config.${foreign.join(", config.")}` : null;
}

const ProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: ProviderTypeSchema,
  priority: z.number(),
  enabled: z.boolean(),
  config: ProviderConfigSchema,
  hasSecret: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const ProviderRefSchema = z.object({ id: z.string(), name: z.string(), type: ProviderTypeSchema });

/**
 * Result of a provider test send. A provider that refuses the email is still
 * a 200 with ok: false; request errors (not found, forbidden) keep their status.
 */
const ProviderTestResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    messageId: z.string(),
    provider: ProviderRefSchema,
    durationMs: z.number(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    retryable: z.boolean(),
    provider: ProviderRefSchema,
    durationMs: z.number(),
  }),
]);

const InvitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: TenantRoleSchema,
  status: z.string(),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});

export const TenantModel = {
  tenant: TenantSchema,
  listQuery: z.object({
    all: z
      .union([z.boolean(), z.enum(["true", "false"])])
      .transform((value) => value === true || value === "true")
      .optional(),
  }),
  listResponse: z.object({ tenants: z.array(TenantSchema) }),
  createBody: z.object({
    name: z.string().trim().min(1).max(120),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(SLUG_PATTERN, "Slug must be 1-48 lowercase letters, digits or dashes")
      .optional(),
    settings: TenantSettingsSchema.optional(),
  }),
  updateBody: z
    .object({
      name: z.string().trim().min(1).max(120).optional(),
      status: z.enum(["active", "suspended"]).optional(),
      settings: TenantSettingsSchema.optional(),
    })
    .strict(),
  idParams: z.object({ id: z.string().min(1) }),
  userParams: z.object({ userId: z.string().uuid() }),
  membersResponse: z.object({ members: z.array(MemberSchema) }),
  addMemberBody: z.object({
    email: z.string().email(),
    name: z.string().trim().min(1).max(120).optional(),
    role: TenantRoleSchema.default("member"),
  }),
  updateMemberBody: z.object({ role: TenantRoleSchema }),
  member: MemberSchema,
  domain: DomainSchema,
  domainsResponse: z.object({ domains: z.array(DomainSchema) }),
  addDomainBody: z.object({ domain: z.string().trim().min(3).max(253) }),
  invitation: InvitationSchema,
  invitationsResponse: z.object({ invitations: z.array(InvitationSchema) }),
  inviteBody: z.object({
    email: z.string().email(),
    role: TenantRoleSchema.default("member"),
  }),
  provider: ProviderSchema,
  providersResponse: z.object({ providers: z.array(ProviderSchema) }),
  createProviderBody: z
    .object({
      name: z.string().trim().min(1).max(64),
      type: ProviderTypeSchema,
      priority: z.number().int().min(0).max(1000).default(0),
      enabled: z.boolean().default(true),
      config: ProviderConfigSchema.default({}),
      /**
       * SMTP password, Resend API key, SES secret access key or ACS access
       * key. Stored encrypted.
       */
      secret: z.string().min(1).max(4096),
    })
    .superRefine((value, ctx) => {
      const message = providerConfigError(value.type, value.config);
      if (message) ctx.addIssue({ code: "custom", message, path: ["config"] });
    }),
  updateProviderBody: z
    .object({
      name: z.string().trim().min(1).max(64).optional(),
      priority: z.number().int().min(0).max(1000).optional(),
      enabled: z.boolean().optional(),
      config: ProviderConfigSchema.optional(),
      secret: z.string().min(1).max(4096).optional(),
    })
    .strict(),
  testProviderBody: z
    .object({
      to: z.string().trim().email(),
      subject: z.string().trim().min(1).max(200).optional(),
      /** Plain-text body; a short default is used when left out. */
      text: z.string().min(1).max(20_000).optional(),
      html: z.string().min(1).max(200_000).optional(),
    })
    .strict(),
  testProviderResult: ProviderTestResultSchema,
  deletedResponse: z.object({ deleted: z.literal(true) }),
};

export type TenantModel = {
  tenant: z.infer<typeof TenantModel.tenant>;
  createBody: z.infer<typeof TenantModel.createBody>;
  updateBody: z.infer<typeof TenantModel.updateBody>;
  member: z.infer<typeof TenantModel.member>;
  addMemberBody: z.infer<typeof TenantModel.addMemberBody>;
  invitation: z.infer<typeof TenantModel.invitation>;
  inviteBody: z.infer<typeof TenantModel.inviteBody>;
  domain: z.infer<typeof TenantModel.domain>;
  provider: z.infer<typeof TenantModel.provider>;
  createProviderBody: z.infer<typeof TenantModel.createProviderBody>;
  updateProviderBody: z.infer<typeof TenantModel.updateProviderBody>;
  testProviderBody: z.infer<typeof TenantModel.testProviderBody>;
  testProviderResult: z.infer<typeof TenantModel.testProviderResult>;
};
