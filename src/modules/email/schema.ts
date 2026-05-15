import { z } from "zod";

const FromSchema = z
  .union([
    z.email(),
    z.object({
      name: z.string().min(1),
      email: z.email(),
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
};

export type EmailModel = {
  sendBody: z.infer<typeof EmailModel.sendBody>;
  sendResponse: z.infer<typeof EmailModel.sendResponse>;
};
