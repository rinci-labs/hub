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

export const EmailModel = {
  sendBody: z.object({
    to: z.string().email(),
    subject: z.string(),
    body: z.string(),
    from: FromSchema,
    account: z.string().optional(),
    smtp: SmtpCredentialSchema.describe(
      "Ad-hoc SMTP credentials (overrides pre-configured accounts)",
    ),
  }),
  sendResponse: z.object({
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
  providersConfigBody: z.infer<typeof EmailModel.providersConfigBody>;
  providersResponse: z.infer<typeof EmailModel.providersResponse>;
};

export type EmailSendJob = EmailModel["sendBody"] & {
  html?: string;
  requestId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
  userName?: string | null;
};
