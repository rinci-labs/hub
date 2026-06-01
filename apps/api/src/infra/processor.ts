import { SmtpTransport, type SmtpServerConfig } from "../config/smtp";
import { env, type SmtpCredentials } from "../config/env";
import { ResendTransport } from "../config/resend";
import { logger } from "../libs/logger";
import type { EmailModel, EmailSendJob } from "../modules/email/schema";
import type { EmailProviderName } from "../config/env.shared";
import { getEmailProviderOrder } from "../config/email-providers";
import { AuthRepository } from "../modules/auth/repository";

const FROM_DISPLAY_NAME = "Rinci";

function extractEmailAddress(value: string): string | undefined {
  const trimmed = value.trim();
  const bracketMatch = trimmed.match(/<([^>]+)>/);
  const email = bracketMatch?.[1]?.trim() ?? trimmed;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}

export function formatEmailFromWithDisplayName(value: string, displayName?: string): string {
  const email = extractEmailAddress(value);
  if (!email) throw new Error("Sender email address is required");
  return `"${displayName ?? FROM_DISPLAY_NAME}" <${email}>`;
}

function getRequestDisplayName(
  dataFrom: EmailModel["sendBody"]["from"],
): string | undefined {
  if (!dataFrom) return undefined;
  if (typeof dataFrom === "string") {
    return extractEmailAddress(dataFrom) ? undefined : dataFrom.trim() || undefined;
  }
  return dataFrom.name;
}

function formatRequestFrom(
  dataFrom: EmailModel["sendBody"]["from"],
): string | undefined {
  if (!dataFrom) return undefined;
  if (typeof dataFrom === "string") {
    if (!extractEmailAddress(dataFrom)) return undefined;
    // Preserve "Name <email>" format as-is
    if (/^[^<>]+<[^<>]+>$/.test(dataFrom.trim())) return dataFrom;
    return formatEmailFromWithDisplayName(dataFrom);
  }
  return formatEmailFromWithDisplayName(dataFrom.email, dataFrom.name);
}

export function resolveResendSender(
  dataFrom: EmailModel["sendBody"]["from"],
  resendDefaultFrom: string | undefined,
  displayName?: string,
): string | undefined {
  if (resendDefaultFrom)
    return formatEmailFromWithDisplayName(resendDefaultFrom, displayName);
  return formatRequestFrom(dataFrom);
}

export function resolveZohoSender(
  zohoFrom: string | undefined,
  zohoUser: string | undefined,
  displayName?: string,
): string | undefined {
  if (zohoFrom && extractEmailAddress(zohoFrom)) {
    return formatEmailFromWithDisplayName(zohoFrom, displayName);
  }
  if (zohoUser) return formatEmailFromWithDisplayName(zohoUser, displayName);
  return undefined;
}

export class EmailProcessor {
  constructor(
    private readonly data: EmailSendJob,
    private readonly jobId?: string,
  ) {}

  private resolveCredentials():
    | SmtpCredentials
    | { user: string; pass: string } {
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

    if (this.data.account && this.data.account !== "default") {
      const account = accounts.find((a) => a.id === this.data.account);
      if (!account)
        throw new Error(`SMTP account '${this.data.account}' not found`);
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

  private formatFrom(
    credentials: SmtpCredentials | { user: string; pass: string },
    server: SmtpServerConfig,
  ): string {
    const dataFrom = this.data.from;
    const requestFrom = formatRequestFrom(dataFrom);
    if (requestFrom) return requestFrom;

    const displayName = getRequestDisplayName(dataFrom) ?? this.data.userName ?? undefined;

    if ("defaultFrom" in credentials && credentials.defaultFrom) {
      return formatEmailFromWithDisplayName(credentials.defaultFrom, displayName);
    }

    const user = "id" in credentials
      ? (credentials.user ?? `${credentials.id}@${server.host}`)
      : credentials.user;
    return formatEmailFromWithDisplayName(user, displayName);
  }

  private resolveResendFrom(): string {
    const displayName = getRequestDisplayName(this.data.from) ?? this.data.userName ?? undefined;
    const providerFrom = resolveResendSender(
      this.data.from,
      env.RESEND_DEFAULT_FROM,
      displayName,
    );
    if (providerFrom) return providerFrom;

    const server = this.resolveServer();
    const credentials = this.resolveCredentials();
    return this.formatFrom(credentials, server);
  }

  private resolveZohoFrom(): string {
    const displayName = getRequestDisplayName(this.data.from) ?? this.data.userName ?? undefined;
    const providerFrom = resolveZohoSender(
      env.ZOHO_SMTP_FROM,
      env.ZOHO_SMTP_USER,
      displayName,
    );
    if (!providerFrom) throw new Error("No Zoho SMTP sender configured");
    return providerFrom;
  }

  private async sendWithSmtp(): Promise<string> {
    const server = this.resolveServer();
    const credentials = this.resolveCredentials();
    const transport = new SmtpTransport(server, credentials);
    const fromFormatted = this.formatFrom(credentials, server);

    logger.debug({
      accountId: "id" in credentials ? credentials.id : "adhoc",
      fromFormatted,
      server,
    });

    const info = await transport.send({
      from: fromFormatted,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
    });

    logger.info(
      {
        jobId: this.jobId,
        messageId: info.messageId,
        accountId: "id" in credentials ? credentials.id : "adhoc",
      },
      "Email relayed to SMTP server",
    );

    return info.messageId;
  }

  private async sendWithZoho(): Promise<string> {
    if (!env.ZOHO_SMTP_USER || !env.ZOHO_SMTP_PASS) {
      throw new Error("No Zoho SMTP credentials configured");
    }

    const server = {
      host: env.ZOHO_SMTP_HOST,
      port: env.ZOHO_SMTP_PORT,
    };
    const transport = new SmtpTransport(server, {
      user: env.ZOHO_SMTP_USER,
      pass: env.ZOHO_SMTP_PASS,
    });
    const from = this.resolveZohoFrom();

    logger.info(
      { jobId: this.jobId, to: this.data.to, from, server },
      "Processing email transmission through Zoho SMTP",
    );

    const info = await transport.send({
      from,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
    });

    logger.info(
      { jobId: this.jobId, messageId: info.messageId },
      "Email relayed through Zoho SMTP",
    );

    return info.messageId;
  }

  private async sendWithResend(): Promise<string> {
    if (!env.RESEND_API_KEY) {
      throw new Error("No Resend API key configured");
    }

    const transport = new ResendTransport({
      apiKey: env.RESEND_API_KEY,
      endpoint: env.RESEND_ENDPOINT,
    });
    const from = this.resolveResendFrom();

    logger.info(
      { jobId: this.jobId, to: this.data.to, from },
      "Processing email transmission through Resend",
    );

    const info = await transport.send({
      from,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
      idempotencyKey: this.jobId ? `hub-email/${this.jobId}` : undefined,
    });

    logger.info(
      { jobId: this.jobId, messageId: info.messageId },
      "Email relayed through Resend",
    );

    return info.messageId;
  }

  private sendWithProvider(provider: EmailProviderName): Promise<string> {
    if (provider === "smtp") return this.sendWithSmtp();
    if (provider === "zoho") return this.sendWithZoho();
    return this.sendWithResend();
  }

  private eventMetadata(): Record<string, unknown> {
    const account = this.data.account && this.data.account !== "default"
      ? this.data.account
      : env.SMTP_ACCOUNTS[0]?.id;

    return {
      body: this.data.body,
      html: this.data.html ?? null,
      from: this.data.from ?? null,
      account: account ?? null,
      hasAdhocSmtp: Boolean(this.data.smtp),
      smtp: this.data.smtp
        ? {
            host: this.data.smtp.host,
            port: this.data.smtp.port,
            user: this.data.smtp.user,
          }
        : null,
    };
  }

  private async recordEvent(input: {
    status: "processing" | "sent" | "failed";
    provider?: EmailProviderName | null;
    messageId?: string | null;
    error?: string | null;
  }): Promise<void> {
    await AuthRepository.safe(
      AuthRepository.recordEmailEvent({
        userId: this.data.userId,
        apiKeyId: this.data.apiKeyId,
        requestId: this.data.requestId,
        jobId: this.jobId,
        to: this.data.to,
        subject: this.data.subject,
        status: input.status,
        provider: input.provider ?? null,
        messageId: input.messageId ?? null,
        error: input.error ?? null,
        metadata: this.eventMetadata(),
      }),
      undefined,
    );
  }

  async process(): Promise<string> {
    const providerOrder = await getEmailProviderOrder();

    logger.info(
      { jobId: this.jobId, to: this.data.to, providerOrder },
      "Processing email transmission",
    );

    let lastError: unknown;

    for (const [index, provider] of providerOrder.entries()) {
      try {
        await this.recordEvent({ status: "processing", provider });
        const messageId = await this.sendWithProvider(provider);
        await this.recordEvent({ status: "sent", provider, messageId });
        return messageId;
      } catch (error) {
        lastError = error;
        const hasNextProvider = index < providerOrder.length - 1;
        const errorMessage =
          error instanceof Error ? error.message : String(error);

        await this.recordEvent({
          status: "failed",
          provider,
          error: errorMessage,
        });

        logger.warn(
          {
            jobId: this.jobId,
            provider,
            error: errorMessage,
          },
          hasNextProvider
            ? "Email provider failed, trying next provider"
            : "Email provider failed",
        );
      }
    }

    if (providerOrder.length === 0) {
      await this.recordEvent({
        status: "failed",
        provider: null,
        error: "No email providers are enabled",
      });
      throw new Error("No email providers are enabled");
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("No email provider completed the transmission");
  }
}

export const processEmail = async (
  data: EmailSendJob,
  id?: string,
) => {
  const processor = new EmailProcessor(data, id);
  return await processor.process();
};
