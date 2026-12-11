import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { EmailProviderConfigStore } from "../../config/email-providers";
import { EmailService, normalizeResendPayload } from "./service";
import { EmailModel, type EmailModel as EmailModelType } from "./schema";
import { AuthManager } from "../auth/service";
import { requireScopeOrTenantAdmin } from "../tenants/policy";
import { AuthRepository } from "../auth/repository";

export const emailController = new Elysia({ prefix: "/emails" })
  .use(authHub)
  .post(
    "/",
    async ({
      auth,
      body,
      request,
    }): Promise<EmailModelType["resendSendResponse"]> => {
      // API keys need emails:send; signed-in tenant admins may send too
      // (the dashboard's test send), as with the AI gateway.
      requireScopeOrTenantAdmin(auth, "emails:send");
      const requestId = AuthManager.getRequestId(request);
      const idempotencyKey = request.headers.get("idempotency-key")
        ?? request.headers.get("x-idempotency-key");
      const payload = normalizeResendPayload(body);
      const id = `email_${crypto.randomUUID().replaceAll("-", "")}`;

      logger.info(
        {
          authMethod: auth.method,
          to: payload.to,
          bodyContainsHtml: Boolean(body.html),
          hasIdempotencyKey: Boolean(idempotencyKey),
        },
        "Resend-compatible email route accepted request",
      );

      await EmailService.send(payload, {
        requestId,
        jobId: id,
        idempotencyKey,
        auth,
      });

      await AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth,
          requestId,
          jobId: id,
          to: payload.to,
          subject: payload.subject,
          status: "queued",
          provider: null,
          messageId: null,
          error: null,
          metadata: {
            from: payload.from ?? null,
            hasHtml: Boolean(body.html),
            tags: body.tags ?? [],
            compatibleApi: "resend",
          },
        }),
        undefined,
      );

      return { id, queued: true };
    },
    {
      auth: true,
      body: EmailModel.resendSendBody,
      response: {
        200: EmailModel.resendSendResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Emails"],
        summary: "Send an email with a Resend-compatible payload",
        description:
          "Accepts the common Resend POST /emails shape and queues delivery through the configured Hub providers.",
      },
    },
  )
  .get(
    "/providers",
    (): Promise<EmailModelType["providersResponse"]> => {
      return EmailService.providers();
    },
    {
      auth: true,
      response: {
        200: EmailModel.providersResponse,
        401: ErrorModel.unauthorized,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Emails"],
        summary: "List configured email providers",
        description:
          "Returns non-secret details of the platform (env-configured) providers. SMTP is primary; Zoho then Resend are fallbacks when configured.",
      },
    },
  )
  .put(
    "/providers",
    async ({ auth, body }): Promise<EmailModelType["providersResponse"]> => {
      AuthManager.requirePlatformAdmin(auth);
      try {
        await EmailProviderConfigStore.update(body);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "Redis is required to update email provider config"
        ) {
          throw ErrorResponses.serviceUnavailable("Redis");
        }
        throw error;
      }
      return EmailService.providers();
    },
    {
      auth: true,
      body: EmailModel.providersConfigBody,
      response: {
        200: EmailModel.providersResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Emails"],
        summary: "Update email provider routing",
        description:
          "Stores platform provider ordering and enabled flags in Redis. Platform admin access is required. Tenants manage their own providers under /api/tenants/current/email-providers.",
      },
    },
  )
  .post(
    "/send",
    async ({
      auth,
      body,
      request,
    }): Promise<EmailModelType["sendResponse"]> => {
      // API keys need emails:send; signed-in tenant admins may send too
      // (the dashboard's test send), as with the AI gateway.
      requireScopeOrTenantAdmin(auth, "emails:send");
      const requestId = AuthManager.getRequestId(request);
      const idempotencyKey = request.headers.get("x-idempotency-key");

      logger.info(
        {
          authMethod: auth.method,
          to: body.to,
          account: body.account ?? null,
          bodyContainsHtml: /<[^>]+>/.test(body.body),
          hasCustomFrom: Boolean(body.from),
          hasAdhocSmtp: Boolean(body.smtp),
          hasIdempotencyKey: Boolean(idempotencyKey),
        },
        "Email send route accepted request",
      );

      const result = await EmailService.send(body, {
        requestId,
        idempotencyKey,
        auth,
      });

      await AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth,
          requestId,
          to: body.to,
          subject: body.subject,
          status: "queued",
          provider: null,
          messageId: null,
          error: null,
          metadata: {
            body: body.body,
            from: body.from ?? null,
            account: body.account ?? null,
            hasHtml: /<[^>]+>/.test(body.body),
            hasAdhocSmtp: Boolean(body.smtp),
          },
        }),
        undefined,
      );

      logger.debug({ to: body.to, queued: result.queued }, "Email send route queued request");

      return result;
    },
    {
      auth: true,
      body: EmailModel.sendBody,
      response: {
        200: EmailModel.sendResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Emails"], summary: "Queue an email for sending" },
    },
  );
