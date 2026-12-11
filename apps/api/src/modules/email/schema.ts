import { z } from "zod";

const EmailAddressSchema = z.email();
const EmailAddressWithDisplayNameSchema = z.string().refine((value) => {
  const match = value.trim().match(/^[^<>]+<([^<>]+)>$/);
  return Boolean(match && EmailAddressSchema.safeParse(match[1]?.trim()).success);
}, "Invalid email address");

const FromSchema = z
  .union([
    EmailAddressSchema,
    EmailAddressWithDisplayNameSchema,
    z.string().min(1),
    z.object({
      name: z.string().min(1),
      email: EmailAddressSchema,
    }),
  ])
  .optional();

const SmtpCredentialSchema = z
  .object({
    host: z.string(),
    port: z.coerce.number(),
    user: z.string(),
    pass: z.string(),
  })
  .optional();

const EmailProviderSchema = z.enum(["smtp", "zoho", "resend"]);

const ResendEmailAddressSchema = z.union([
  EmailAddressSchema,
  EmailAddressWithDisplayNameSchema,
]);

const ResendRecipientsSchema = z.union([
  ResendEmailAddressSchema,
  z.array(ResendEmailAddressSchema).min(1).max(50),
]);

export const EmailModel = {
  sendBody: z.object({
    to: z.string().email(),
    subject: z.string(),
    body: z.string(),
    from: FromSchema,
    by: FromSchema,
    account: z.string().optional(),
    smtp: SmtpCredentialSchema.describe(
      "Ad-hoc SMTP credentials (overrides pre-configured accounts)",
    ),
  }),
  sendResponse: z.object({
    queued: z.literal(true),
  }),
  resendSendBody: z
    .object({
      from: FromSchema,
      by: FromSchema,
      to: ResendRecipientsSchema,
      subject: z.string().min(1).max(998),
      text: z.string().max(500_000).optional(),
      html: z.string().max(500_000).optional(),
      reply_to: ResendRecipientsSchema.optional(),
      tags: z.array(z.object({
        name: z.string().min(1).max(64),
        value: z.string().min(1).max(256),
      })).max(10).optional(),
    })
    .refine((value) => Boolean(value.text || value.html), {
      message: "Either text or html is required",
      path: ["text"],
    }),
  resendSendResponse: z.object({
    id: z.string(),
    queued: z.literal(true),
  }),
  providersConfigBody: z.object({
    order: z.array(EmailProviderSchema).nonempty().optional(),
    enabled: z
      .object({
        smtp: z.boolean().optional(),
        zoho: z.boolean().optional(),
        resend: z.boolean().optional(),
      })
      .optional(),
  }),
  providersResponse: z.object({
    order: z.array(EmailProviderSchema),
    primary: EmailProviderSchema.optional(),
    fallback: EmailProviderSchema.optional(),
    providers: z.array(
      z.object({
        name: EmailProviderSchema,
        order: z.number(),
        role: z.enum(["primary", "fallback", "disabled"]),
        configured: z.boolean(),
        host: z.string().optional(),
        endpoint: z.string().optional(),
        accounts: z.array(z.string()).optional(),
      }),
    ),
  }),
};

export type EmailModel = {
  sendBody: z.infer<typeof EmailModel.sendBody>;
  sendResponse: z.infer<typeof EmailModel.sendResponse>;
  resendSendBody: z.infer<typeof EmailModel.resendSendBody>;
  resendSendResponse: z.infer<typeof EmailModel.resendSendResponse>;
  providersConfigBody: z.infer<typeof EmailModel.providersConfigBody>;
  providersResponse: z.infer<typeof EmailModel.providersResponse>;
};

export type EmailSendJob = EmailModel["sendBody"] & {
  html?: string;
  /** Owning tenant. Jobs queued before multi-tenancy have none (default tenant). */
  tenantId?: string | null;
  requestId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
  userName?: string | null;
};
