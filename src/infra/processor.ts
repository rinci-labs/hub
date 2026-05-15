import { createSmtpTransporter } from "../config/smtp";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import type { EmailModel } from "../modules/email/schema";

/**
 * Pure processor logic that can be reused across different worker environments.
 */
export const processEmail = async (
  data: EmailModel["sendBody"],
  id?: string
) => {
  const transporter = createSmtpTransporter(env);

  logger.info({ jobId: id, to: data.to }, "Processing email transmission");

  const info = await transporter.sendMail({
    from: env.SMTP_FROM || '"Kita Hub" <noreply@mail.kita.blue>',
    to: data.to,
    subject: data.subject,
    text: data.body,
  });

  logger.info({ jobId: id, messageId: info.messageId }, "Email relayed to SMTP server");
  return info.messageId;
};
