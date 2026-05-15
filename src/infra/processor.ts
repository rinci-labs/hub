import { createSmtpTransporter } from "../config/smtp";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import type { EmailModel } from "../modules/email/schema";

function formatFrom(dataFrom: EmailModel["sendBody"]["from"], envFrom: string): string {
  // If request provided a specific 'from'
  if (dataFrom) {
    if (typeof dataFrom === "string") return dataFrom;
    return `"${dataFrom.name}" <${dataFrom.email}>`;
  }
  
  // Fallback to environment variable or hardcoded default
  return envFrom || '"Kita" <noreply@mail.kita.blue>';
}

/**
 * Pure processor logic that can be reused across different worker environments.
 */
export const processEmail = async (
  data: EmailModel["sendBody"],
  id?: string
) => {
  const transporter = createSmtpTransporter(env);

  logger.info({ jobId: id, to: data.to }, "Processing email transmission");

  const fromFormatted = formatFrom(data.from, env.SMTP_FROM);

  const info = await transporter.sendMail({
    from: fromFormatted,
    to: data.to,
    subject: data.subject,
    text: data.body,
  });

  logger.info({ jobId: id, messageId: info.messageId, from: fromFormatted }, "Email relayed to SMTP server");
  return info.messageId;
};
