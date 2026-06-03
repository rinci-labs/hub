import type { EmailModel, EmailSendJob } from "./schema";
import { logger } from "../../libs/logger";
import { ErrorResponses } from "../../libs/errors";
import { getEmailProviderConfig } from "../../config/email-providers";
import type { AuthContext } from "../auth/types";
import { AuthRepository } from "../auth/repository";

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
    const payload: EmailSendJob = {
      ...normalizeEmailPayload(data),
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
      userName: opts?.auth?.user.name ?? null,
    };
    const dedupeInput = opts?.idempotencyKey?.trim()
      ? `${opts.idempotencyKey.trim()}::${payload.to}::${payload.subject}`
      : undefined;
    const jobId = opts?.jobId ?? (dedupeInput ? await this.sha256(dedupeInput) : undefined);

    try {
      const { getEmailQueue } = await import("../../libs/queue");
      await getEmailQueue().add("send", payload, jobId ? { jobId } : undefined);
      logger.info(
        {
          to: payload.to,
          subject: payload.subject,
          requestId: opts?.requestId,
          jobId,
        },
        "Email queued to BullMQ",
      );
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      logger.error(
        {
          error: errorMsg,
          to: payload.to,
          stack: err instanceof Error ? err.stack : undefined,
        },
        "Failed to queue email",
      );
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
