import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import type { SmtpCredentials } from "./env";

export interface SmtpServerConfig {
  host: string;
  port: number;
}

export class SmtpTransport {
  private readonly transporter: Transporter;
  private readonly authUser: string;

  constructor(
    server: SmtpServerConfig,
    credentials: SmtpCredentials | { user: string; pass: string },
  ) {
    const user =
      "id" in credentials
        ? (credentials.user ?? credentials.id)
        : credentials.user;
    this.authUser = user;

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

  send(options: SendMailOptions) {
    // Envelope MAIL FROM must be the authenticated account, otherwise the
    // mail server rejects (e.g. Stalwart 501 5.5.4 "not allowed to send from
    // this address"). The requested `from` is preserved as the header From.
    const toField = (v: any): string | string[] | undefined => {
      if (!v) return undefined;
      if (typeof v === "string") return v;
      if (Array.isArray(v))
        return v.map((a) =>
          typeof a === "string" ? a : (a.address ?? String(a)),
        );
      return v.address ?? String(v);
    };

    const envelope = options.envelope ?? {
      from: this.authUser,
      to: toField(options.to),
      cc: toField(options.cc),
      bcc: toField(options.bcc),
    };

    return this.transporter.sendMail({ ...options, envelope } as any);
  }
}
