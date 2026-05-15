import nodemailer from "nodemailer";
import { env as fallbackEnv, type Env } from "./env";

/**
 * Creates a nodemailer transporter based on the provided environment configuration.
 */
export function createSmtpTransporter(env: Env = fallbackEnv) {
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,

    // 587 = STARTTLS
    secure: env.SMTP_PORT === 465, // true for 465, false for other ports
    debug: process.env.NODE_ENV !== "production",

    auth:
      env.SMTP_USER && env.SMTP_PASS
        ? {
            user: env.SMTP_USER,
            pass: env.SMTP_PASS,
          }
        : undefined,
  });
}
