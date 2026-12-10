import type { EmailModel, EmailSendJob } from "./schema";
import { env } from "../../config/env";
import { logger } from "../../libs/logger";
import { AppError, ErrorCode, ErrorResponses } from "../../libs/errors";
import { RateLimiter } from "../../libs/rate-limit";
import { getEmailProviderConfig } from "../../config/email-providers";
import type { AuthContext } from "../auth/types";
import { AuthRepository } from "../auth/repository";
import { effectiveSettings, emailDomain, isDomainCovered } from "../tenants/policy";
import { TenantRepository } from "../tenants/repository";

const tenantEmailLimiter = new RateLimiter({
  keyPrefix: "tenant-emails",
  limit: 120,
  windowMs: 60_000,
});

function requestedFromAddress(from: EmailModel["sendBody"]["from"]): string | undefined {
  if (!from) return undefined;
  return typeof from === "string" ? from : from.email;
}

/**
 * Enforce the tenant's sending policy before anything is queued:
 * ad-hoc SMTP permission, verified From domain, and the per-tenant email
 * budget. Returns the tenant id the job is queued under.
 */
export async function assertTenantMaySend(
  auth: AuthContext | undefined,
  data: Pick<EmailModel["sendBody"], "from" | "by" | "smtp">,
): Promise<string | undefined> {
  const tenant = auth?.tenant;
  if (!tenant) {
    if (auth) throw ErrorResponses.forbidden("No tenant selected for sending");
    return undefined;
  }
  const settings = effectiveSettings(tenant.id, tenant.settings);

  if (data.smtp && !settings.allowAdhocSmtp) {
    throw ErrorResponses.forbidden("Ad-hoc SMTP credentials are disabled for this tenant");
  }

  const fromDomain = emailDomain(requestedFromAddress(data.from ?? data.by));
  if (settings.enforceVerifiedDomains && fromDomain) {
    const verified = await AuthRepository.safe(
      TenantRepository.listVerifiedDomainNames(tenant.id),
      [] as string[],
    );
    if (!isDomainCovered(fromDomain, verified)) {
      throw ErrorResponses.forbidden(
        `Sender domain "${fromDomain}" is not a verified domain of this tenant`,
      );
    }
  }

  const rate = await tenantEmailLimiter.increment(
    tenant.id,
    settings.emailsPerMinute ?? env.TENANT_DEFAULT_EMAILS_PER_MINUTE,
  );
  if (rate.exceeded) {
    logger.warn({ limit: rate.limit }, "Tenant email rate limit exceeded");
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      429,
      `Tenant email limit of ${rate.limit}/minute exceeded; retry in ${rate.retryAfterSec}s`,
    );
  }

  return tenant.id;
}

function looksLikeHtml(value: string): boolean {
  return /<!doctype\s+html|<html[\s>]|<body[\s>]|<\/(?:table|div|p|h[1-6]|span)>/i.test(value);
}

function htmlToText(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeEmailPayload(
  data: EmailModel["sendBody"],
): EmailSendJob {
  const from = data.from ?? data.by;

  if (!looksLikeHtml(data.body)) {
    return {
      ...data,
      from,
    };
  }

  return {
    ...data,
    from,
    body: htmlToText(data.body),
    html: data.body,
  };
}

function normalizeRecipient(value: EmailModel["resendSendBody"]["to"]): string {
  return Array.isArray(value) ? value.join(", ") : value;
}

export function normalizeResendPayload(
  data: EmailModel["resendSendBody"],
): EmailModel["sendBody"] {
  return {
    to: normalizeRecipient(data.to),
    subject: data.subject,
    body: data.html ?? data.text ?? "",
    from: data.from ?? data.by,
  };
}

export abstract class EmailService {
  private static async sha256(value: string): Promise<string> {
    const encoded = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  static async send(
    data: EmailModel["sendBody"],
    opts?: {
      requestId?: string;
      jobId?: string;
      idempotencyKey?: string | null;
      auth?: AuthContext;
    },
  ): Promise<EmailModel["sendResponse"]> {
    const tenantId = await assertTenantMaySend(opts?.auth, data);
    const payload: EmailSendJob = {
      ...normalizeEmailPayload(data),
      tenantId,
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
      userName: opts?.auth?.user.name ?? null,
    };
    // Idempotency keys are namespaced per tenant so tenants can't collide.
    const dedupeInput = opts?.idempotencyKey?.trim()
      ? `${tenantId ?? "-"}::${opts.idempotencyKey.trim()}::${payload.to}::${payload.subject}`
      : undefined;
    const jobId = opts?.jobId ?? (dedupeInput ? await this.sha256(dedupeInput) : undefined);

    try {
      const { getEmailQueue } = await import("../../libs/queue");
      await getEmailQueue().add("send", payload, jobId ? { jobId } : undefined);
      logger.info({ jobId, to: payload.to }, "Email queued");
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, jobId, to: payload.to }, "Failed to queue email");
      await AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth: opts?.auth,
          requestId: opts?.requestId,
          jobId,
          to: payload.to,
          subject: payload.subject,
          status: "failed",
          provider: null,
          messageId: null,
          error: errorMsg,
          metadata: {
            from: payload.from ?? null,
            queue: "email",
            phase: "queue",
          },
        }),
        undefined,
      );
      await AuthRepository.safe(
        AuthRepository.recordLog({
          level: "error",
          message: "Failed to queue email",
          requestId: opts?.requestId,
          tenantId,
          userId: opts?.auth?.user.id,
          path: "/api/emails",
          metadata: {
            error: errorMsg,
            jobId: jobId ?? null,
            to: payload.to,
            subject: payload.subject,
          },
        }),
        undefined,
      );
      throw ErrorResponses.queueError(errorMsg);
    }

    return { queued: true };
  }

  static providers(): Promise<EmailModel["providersResponse"]> {
    return getEmailProviderConfig();
  }
}
