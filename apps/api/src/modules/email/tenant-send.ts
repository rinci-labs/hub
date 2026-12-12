import { env } from "../../config/env";
import { AcsTransport } from "../../config/acs";
import { EmailTransportError } from "../../config/email-transport";
import { ResendTransport } from "../../config/resend";
import { SesTransport } from "../../config/ses";
import { SmtpTransport } from "../../config/smtp";
import { DEFAULT_TENANT_ID } from "../../db/schema";
import { logger } from "../../libs/logger";
import { assertProviderDestination, BlockedDestinationError } from "../../libs/outbound";
import { emailDomain, isDomainCovered } from "../tenants/policy";
import type { DeliveryRoute } from "./routing";

/**
 * Sending through one tenant provider. The email worker (infra/processor.ts)
 * and the provider test route (POST /api/tenants/current/email-providers/:id/test)
 * both use this, so a test send behaves exactly like a real one.
 */

export type TenantRoute = Extract<DeliveryRoute, { source: "tenant" }>;

export interface TenantSendMessage {
  /** The formatted From header, already checked with `assertSenderAllowed`. */
  from: string;
  to: string;
  subject: string;
  /** Plain-text body; always sent, also next to `html`. */
  text: string;
  html?: string;
  /** Resend only: makes a retried job send once. */
  idempotencyKey?: string;
}

const FROM_DISPLAY_NAME = "Rinci";

export function extractEmailAddress(value: string): string | undefined {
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

/** The From address is not allowed for the tenant: retrying cannot help. */
export class SenderNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SenderNotAllowedError";
  }
}

/**
 * The provider's own sender (default sender, else the SMTP user) with a
 * display name. Throws SenderNotAllowedError when the provider has neither.
 */
export function providerDefaultSender(route: TenantRoute, displayName?: string): string {
  const configured = route.config.defaultFrom ?? route.config.user;
  if (!configured || !extractEmailAddress(configured)) {
    throw new SenderNotAllowedError(
      `Provider "${route.name}" has no default sender. Edit the provider and set Default sender to an address on a verified sender domain.`,
    );
  }
  return formatEmailFromWithDisplayName(configured, displayName);
}

/**
 * The sender domain must be one of the tenant's verified domains when it
 * enforces them. `allowedDomains` null means no restriction.
 */
export function assertSenderAllowed(from: string, allowedDomains: readonly string[] | null): void {
  if (!allowedDomains) return;
  const domain = emailDomain(from);
  if (!domain || !isDomainCovered(domain, allowedDomains)) {
    throw new SenderNotAllowedError(`Sender domain "${domain ?? from}" is not a verified domain of this tenant`);
  }
}

/**
 * A failure that repeats on every attempt: an HTTPS API rejected the request
 * with a non-retryable status, the destination is blocked, or the sender is
 * not allowed. Other errors (SMTP, network, Resend) are retried.
 */
export function isPermanentSendError(error: unknown): boolean {
  if (error instanceof EmailTransportError) return !error.retryable;
  return error instanceof BlockedDestinationError || error instanceof SenderNotAllowedError;
}

/**
 * Sends one email through exactly one tenant provider: no queue, no
 * fallback. Checks the provider's host or endpoint again first, because DNS
 * can change after the provider was saved. Returns the provider's message id.
 */
export async function sendThroughTenantProvider(
  route: TenantRoute,
  message: TenantSendMessage,
  tenantId: string,
): Promise<string> {
  await assertProviderDestination(tenantId, DEFAULT_TENANT_ID, route.config);
  const { from, to, subject, text, html } = message;

  if (route.provider === "resend") {
    const transport = new ResendTransport({
      apiKey: route.secret,
      endpoint: route.config.endpoint ?? env.RESEND_ENDPOINT,
    });
    const info = await transport.send({ from, to, subject, text, html, idempotencyKey: message.idempotencyKey });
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
    const info = await transport.send({ from, to, subject, text, html });
    logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant SES");
    return info.messageId;
  }

  if (route.provider === "acs") {
    if (!route.config.endpoint) {
      throw new EmailTransportError(`Provider "${route.name}" is missing endpoint`, false);
    }
    const transport = new AcsTransport({ endpoint: route.config.endpoint, accessKey: route.secret });
    const info = await transport.send({ from, to, subject, text, html });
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
  let info: Awaited<ReturnType<SmtpTransport["send"]>>;
  try {
    info = await transport.send({ from, to, subject, text, html });
  } catch (error) {
    throw classifySmtpError(error);
  }
  logger.info({ messageId: info.messageId, providerId: route.providerId }, "Email relayed through tenant SMTP");
  return info.messageId;
}

/**
 * SMTP reply codes say whether to try again: 5xx is a permanent refusal
 * (bad login, unknown or refused address), 4xx is temporary. Errors without
 * a reply code (connection, timeout, TLS) stay as they are and are retried.
 */
export function classifySmtpError(error: unknown): unknown {
  const code = (error as { responseCode?: unknown } | null)?.responseCode;
  if (typeof code !== "number" || !(error instanceof Error)) return error;
  return new EmailTransportError(error.message, code < 500, code);
}
