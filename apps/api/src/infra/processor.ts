import { SmtpTransport, type SmtpServerConfig } from "../config/smtp";
import { env, type SmtpCredentials } from "../config/env";
import { ResendTransport } from "../config/resend";
import { SesTransport } from "../config/ses";
import { AcsTransport } from "../config/acs";
import { EmailTransportError } from "../config/email-transport";
import { logger } from "../libs/logger";
import type { EmailModel, EmailSendJob } from "../modules/email/schema";
import { AuthRepository } from "../modules/auth/repository";
import { planDelivery, type DeliveryRoute } from "../modules/email/routing";
import { emailDomain, isDomainCovered } from "../modules/tenants/policy";
import { UnrecoverableError } from "bullmq";
import { DEFAULT_TENANT_ID } from "../db/schema";
import { assertProviderDestination, BlockedDestinationError } from "../libs/outbound";
import { UsageMeter } from "../modules/usage/meter";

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
  private tenantId: string | null = null;
  private allowedDomains: string[] | null = null;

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

    this.assertSenderAllowed(fromFormatted);
    logger.debug(
      { accountId: "id" in credentials ? credentials.id : "adhoc", from: fromFormatted, host: server.host },
      "Sending through platform SMTP",
    );

    const info = await transport.send({
      from: fromFormatted,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
    });

    logger.info(
      { messageId: info.messageId, accountId: "id" in credentials ? credentials.id : "adhoc" },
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

    this.assertSenderAllowed(from);
    logger.debug({ from, host: server.host }, "Sending through Zoho SMTP");

    const info = await transport.send({
      from,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
    });

    logger.info({ messageId: info.messageId }, "Email relayed through Zoho SMTP");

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

    this.assertSenderAllowed(from);
    logger.debug({ from }, "Sending through Resend");

    const info = await transport.send({
      from,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
      idempotencyKey: this.jobId ? `hub-email/${this.jobId}` : undefined,
    });

    logger.info({ messageId: info.messageId }, "Email relayed through Resend");

    return info.messageId;
  }

  /** Sender domain must be one of the tenant's verified domains when it enforces them. */
  private assertSenderAllowed(from: string): void {
    if (!this.allowedDomains) return;
    const domain = emailDomain(from);
    if (!domain || !isDomainCovered(domain, this.allowedDomains)) {
      throw new SenderNotAllowedError(
        `Sender domain "${domain ?? from}" is not a verified domain of this tenant`,
      );
    }
  }

  private displayName(): string | undefined {
    return getRequestDisplayName(this.data.from) ?? this.data.userName ?? undefined;
  }

  private async sendWithTenantProvider(
    route: Extract<DeliveryRoute, { source: "tenant" }>,
  ): Promise<string> {
    const configuredFrom = route.config.defaultFrom ?? route.config.user;
    const from =
      formatRequestFrom(this.data.from) ??
      (configuredFrom ? formatEmailFromWithDisplayName(configuredFrom, this.displayName()) : undefined);
    if (!from) throw new SenderNotAllowedError(`Provider "${route.name}" has no default sender`);
    this.assertSenderAllowed(from);
    // Checked again at send time: DNS can change after the provider was saved.
    await assertProviderDestination(this.tenantId ?? DEFAULT_TENANT_ID, DEFAULT_TENANT_ID, route.config);

    if (route.provider === "resend") {
      const transport = new ResendTransport({
        apiKey: route.secret,
        endpoint: route.config.endpoint ?? env.RESEND_ENDPOINT,
      });
      const info = await transport.send({
        from,
        to: this.data.to,
        subject: this.data.subject,
        text: this.data.body,
        html: this.data.html,
        idempotencyKey: this.jobId ? `hub-email/${this.jobId}` : undefined,
      });
      logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant Resend");
      return info.messageId;
    }

    if (route.provider === "ses") {
      if (!route.config.region || !route.config.accessKeyId) {
        throw new EmailTransportError(`Provider "${route.name}" is missing region or accessKeyId`, false);
      }
      const transport = new SesTransport({
        region: route.config.region,
        accessKeyId: route.config.accessKeyId,
        secretAccessKey: route.secret,
        configurationSet: route.config.configurationSet,
      });
      const info = await transport.send({
        from,
        to: this.data.to,
        subject: this.data.subject,
        text: this.data.body,
        html: this.data.html,
      });
      logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant SES");
      return info.messageId;
    }

    if (route.provider === "acs") {
      if (!route.config.endpoint) {
        throw new EmailTransportError(`Provider "${route.name}" is missing endpoint`, false);
      }
      const transport = new AcsTransport({ endpoint: route.config.endpoint, accessKey: route.secret });
      const info = await transport.send({
        from,
        to: this.data.to,
        subject: this.data.subject,
        text: this.data.body,
        html: this.data.html,
      });
      logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant ACS");
      return info.messageId;
    }

    if (!route.config.host || !route.config.port || !route.config.user) {
      throw new Error(`Provider "${route.name}" is missing host, port or user`);
    }
    const transport = new SmtpTransport(
      { host: route.config.host, port: route.config.port, tls: route.config.tls ?? "auto" },
      { user: route.config.user, pass: route.secret },
    );
    const info = await transport.send({
      from,
      to: this.data.to,
      subject: this.data.subject,
      text: this.data.body,
      html: this.data.html,
    });
    logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant SMTP");
    return info.messageId;
  }

  private sendWithRoute(route: DeliveryRoute): Promise<string> {
    if (route.source === "tenant") return this.sendWithTenantProvider(route);
    if (route.provider === "smtp") return this.sendWithSmtp();
    if (route.provider === "zoho") return this.sendWithZoho();
    return this.sendWithResend();
  }

  private eventMetadata(route?: DeliveryRoute): Record<string, unknown> {
    const account = this.data.account && this.data.account !== "default"
      ? this.data.account
      : env.SMTP_ACCOUNTS[0]?.id;

    return {
      body: this.data.body,
      html: this.data.html ?? null,
      from: this.data.from ?? null,
      account: route?.source === "tenant" ? null : (account ?? null),
      route: route?.source ?? null,
      providerName: route?.source === "tenant" ? route.name : null,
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
    route?: DeliveryRoute;
    messageId?: string | null;
    error?: string | null;
  }): Promise<void> {
    await AuthRepository.safe(
      AuthRepository.recordEmailEvent({
        tenantId: this.tenantId,
        userId: this.data.userId,
        apiKeyId: this.data.apiKeyId,
        requestId: this.data.requestId,
        jobId: this.jobId,
        to: this.data.to,
        subject: this.data.subject,
        status: input.status,
        provider: input.route?.provider ?? null,
        providerId: input.route?.source === "tenant" ? input.route.providerId : null,
        messageId: input.messageId ?? null,
        error: input.error ?? null,
        metadata: this.eventMetadata(input.route),
      }),
      undefined,
    );
  }

  async process(): Promise<string> {
    const plan = await planDelivery(this.data.tenantId);
    this.tenantId = plan.tenantId;
    this.allowedDomains = plan.allowedDomains;

    // Ad-hoc SMTP credentials bypass provider routing entirely.
    const routes: DeliveryRoute[] = this.data.smtp
      ? [{ source: "platform", provider: "smtp" }]
      : plan.routes;

    logger.info(
      { routes: routes.map((route) => (route.source === "tenant" ? `tenant:${route.name}` : route.provider)) },
      "Processing email",
    );

    if (routes.length === 0) {
      const reason = plan.emptyReason ?? "No email providers are enabled";
      await this.recordEvent({ status: "failed", error: reason });
      throw new UnrecoverableError(reason);
    }

    let lastError: unknown;
    let allPermanent = true;

    for (const [index, route] of routes.entries()) {
      try {
        await this.recordEvent({ status: "processing", route });
        const messageId = await this.sendWithRoute(route);
        await this.recordEvent({ status: "sent", route, messageId });
        await UsageMeter.record({
          tenantId: this.tenantId,
          kind: "email",
          provider: route.source === "tenant" ? `tenant:${route.name}` : route.provider,
          refId: this.jobId ?? null,
          userId: this.data.userId ?? null,
          requestId: this.data.requestId ?? null,
        });
        return messageId;
      } catch (error) {
        lastError = error;
        const errorMessage = error instanceof Error ? error.message : String(error);
        await this.recordEvent({ status: "failed", route, error: errorMessage });

        // A sender-policy violation fails the same way on every provider.
        if (error instanceof SenderNotAllowedError) {
          logger.warn({ provider: route.provider, error: errorMessage }, "Email rejected by sender policy");
          throw new UnrecoverableError(errorMessage);
        }
        if (!isPermanentSendError(error)) allPermanent = false;

        logger.warn(
          { provider: route.provider, source: route.source, error: errorMessage },
          index < routes.length - 1 ? "Email provider failed, trying next provider" : "Email provider failed",
        );
      }
    }

    // Retrying cannot help when every provider rejected the email for good
    // (for example bad credentials or an unverified sender).
    if (allPermanent && lastError instanceof Error) {
      throw new UnrecoverableError(lastError.message);
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("No email provider completed the transmission");
  }
}

/**
 * A failure that repeats on every attempt: an HTTPS API rejected the request
 * with a non-retryable status, or the destination is blocked. Other errors
 * (SMTP, network, Resend) keep today's behaviour and are retried.
 */
export function isPermanentSendError(error: unknown): boolean {
  if (error instanceof EmailTransportError) return !error.retryable;
  return error instanceof BlockedDestinationError;
}

/** The From address is not allowed for the tenant: retrying cannot help. */
export class SenderNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SenderNotAllowedError";
  }
}

export const processEmail = async (
  data: EmailSendJob,
  id?: string,
) => {
  const processor = new EmailProcessor(data, id);
  return await processor.process();
};
