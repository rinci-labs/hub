import { SmtpTransport, type SmtpServerConfig } from "../config/smtp";
import { env, type SmtpCredentials } from "../config/env";
import { logger } from "../libs/logger";
import type { EmailModel } from "../modules/email/schema";

export class EmailProcessor {
  constructor(private readonly data: EmailModel["sendBody"], private readonly jobId?: string) {}

  private resolveCredentials(): SmtpCredentials | { user: string; pass: string } {
    if (this.data.smtp) {
      return {
        user: this.data.smtp.user,
        pass: this.data.smtp.pass,
      };
    }

    const accounts = env.SMTP_ACCOUNTS;
    if (!accounts || accounts.length === 0) {
      throw new Error("No SMTP accounts configured");
    }

    if (this.data.account) {
      const account = accounts.find((a) => a.id === this.data.account);
      if (!account) throw new Error(`SMTP account '${this.data.account}' not found`);
      return account;
    }

    return accounts[0]; // Default account
  }

  private resolveServer(): SmtpServerConfig {
    if (this.data.smtp?.host && this.data.smtp?.port) {
      return { host: this.data.smtp.host, port: this.data.smtp.port };
    }
    return { host: env.SMTP_HOST, port: env.SMTP_PORT };
  }

  private formatFrom(credentials: SmtpCredentials | { user: string; pass: string }, server: SmtpServerConfig): string {
    const dataFrom = this.data.from;
    if (dataFrom) {
      if (typeof dataFrom === "string") return dataFrom;
      return `"${dataFrom.name}" <${dataFrom.email}>`;
    }

    if ("defaultFrom" in credentials && credentials.defaultFrom) {
      return credentials.defaultFrom;
    }

    const user = "user" in credentials ? credentials.user : `${credentials.id}@${server.host}`;
    return user;
  }

  async process(): Promise<string> {
    const server = this.resolveServer();
    const credentials = this.resolveCredentials();
    const transport = new SmtpTransport(server, credentials);
    const fromFormatted = this.formatFrom(credentials, server);

    logger.info({ credentials, fromFormatted, server });

    logger.info(
      { jobId: this.jobId, to: this.data.to, accountId: "id" in credentials ? credentials.id : "adhoc" },
      "Processing email transmission",
    );

    const info = await transport.send({
      from: fromFormatted,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
    });

    logger.info(
      { jobId: this.jobId, messageId: info.messageId, accountId: "id" in credentials ? credentials.id : "adhoc" },
      "Email relayed to SMTP server",
    );

    return info.messageId;
  }
}

export const processEmail = async (data: EmailModel["sendBody"], id?: string) => {
  const processor = new EmailProcessor(data, id);
  return await processor.process();
};
