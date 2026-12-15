import { z } from "zod";
import { TemplateRefSchema } from "../templates/schema";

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
  /** POST /api/emails/send: `subject` and `body`, or a `template`. */
  sendRequestBody: z
    .object({
      to: z.string().email(),
      subject: z.string().optional(),
      body: z.string().optional(),
      template: TemplateRefSchema.optional(),
      from: FromSchema,
      by: FromSchema,
      account: z.string().optional(),
      smtp: SmtpCredentialSchema.describe(
        "Ad-hoc SMTP credentials (overrides pre-configured accounts)",
      ),
    })
    .superRefine((value, ctx) => {
      if (value.template) {
        if (value.subject !== undefined || value.body !== undefined) {
          ctx.addIssue({ code: "custom", message: "Send either template or subject and body, not both", path: ["template"] });
        }
        return;
      }
      if (value.subject === undefined) ctx.addIssue({ code: "custom", message: "subject is required", path: ["subject"] });
      if (value.body === undefined) ctx.addIssue({ code: "custom", message: "body is required", path: ["body"] });
    }),
  sendResponse: z.object({
    queued: z.literal(true),
  }),
  /** POST /api/emails: the Resend shape, or `template` instead of subject, html and text. */
  resendSendBody: z
    .object({
      from: FromSchema,
      by: FromSchema,
      to: ResendRecipientsSchema,
      subject: z.string().min(1).max(998).optional(),
      text: z.string().max(500_000).optional(),
      html: z.string().max(500_000).optional(),
      template: TemplateRefSchema.optional(),
      reply_to: ResendRecipientsSchema.optional(),
      tags: z.array(z.object({
        name: z.string().min(1).max(64),
        value: z.string().min(1).max(256),
      })).max(10).optional(),
    })
    .superRefine((value, ctx) => {
      if (value.template) {
        if (value.subject !== undefined || value.text !== undefined || value.html !== undefined) {
          ctx.addIssue({
            code: "custom",
            message: "Send either template or subject, html and text, not both",
            path: ["template"],
          });
        }
        return;
      }
      if (!value.subject) ctx.addIssue({ code: "custom", message: "subject is required", path: ["subject"] });
      if (!value.text && !value.html) {
        ctx.addIssue({ code: "custom", message: "Either text or html is required", path: ["text"] });
      }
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
  sendRequestBody: z.infer<typeof EmailModel.sendRequestBody>;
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
