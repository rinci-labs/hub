import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import type { SmtpCredentials } from "./env";

export const SMTP_TLS_MODES = ["auto", "starttls", "implicit"] as const;
export type SmtpTlsMode = (typeof SMTP_TLS_MODES)[number];

export interface SmtpServerConfig {
  host: string;
  port: number;
  /**
   * TLS mode for tenant providers. Left out, the platform behaviour applies:
   * implicit TLS on 465, required STARTTLS on 587, opportunistic otherwise.
   */
  tls?: SmtpTlsMode;
}

/** Maps a port and TLS mode to nodemailer's `secure` and `requireTLS`. */
export function smtpTlsOptions(
  port: number,
  mode?: SmtpTlsMode,
): { secure: boolean; requireTLS: boolean } {
  if (mode === "implicit") return { secure: true, requireTLS: false };
  if (mode === "starttls") return { secure: false, requireTLS: true };
  const implicitPorts = mode === "auto" ? [465, 2465] : [465];
  const startTlsPorts = mode === "auto" ? [587, 2587] : [587];
  return {
    secure: implicitPorts.includes(port),
    requireTLS: startTlsPorts.includes(port),
  };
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
      ...smtpTlsOptions(server.port, server.tls),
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
