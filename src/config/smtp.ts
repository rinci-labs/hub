import nodemailer, { type Transporter } from "nodemailer";
import type { SmtpCredentials } from "./env";

export interface SmtpServerConfig {
  host: string;
  port: number;
}

export class SmtpTransport {
  private readonly transporter: Transporter;

  constructor(server: SmtpServerConfig, credentials: SmtpCredentials | { user: string; pass: string }) {
    const user = "user" in credentials ? credentials.user : credentials.id;

    this.transporter = nodemailer.createTransport({
      host: server.host,
      port: server.port,
      secure: server.port === 465,
      requireTLS: server.port === 587, // Force STARTTLS on 587
      auth: {
        user,
        pass: credentials.pass,
      },
    });
  }

  send(options: nodemailer.SendMailOptions) {
    return this.transporter.sendMail(options);
  }
}
