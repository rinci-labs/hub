import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { EmailProviderConfigStore } from "../../config/email-providers";
import { EmailService } from "./service";
import { EmailModel, type EmailModel as EmailModelType } from "./schema";
import { AuthManager } from "../auth/service";
import { AuthRepository } from "../auth/repository";

export const emailController = new Elysia({ prefix: "/emails" })
  .use(authHub)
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
          "Returns non-secret provider setup details. SMTP is primary; Resend is fallback when configured.",
      },
    },
  )
  .put(
    "/providers",
    async ({ auth, body }): Promise<EmailModelType["providersResponse"]> => {
      AuthManager.requireManager(auth);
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
          "Stores provider ordering and enabled flags in Redis. Manager access is required.",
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
      AuthManager.requireScope(auth, "emails:send");
      const requestId = AuthManager.getRequestId(request);
      const idempotencyKey = request.headers.get("x-idempotency-key");

      logger.info(
        {
          requestId,
          userId: auth.user.id,
          authMethod: auth.method,
          to: body.to,
          account: body.account ?? "default",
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
            account: body.account ?? "default",
            hasHtml: /<[^>]+>/.test(body.body),
            hasAdhocSmtp: Boolean(body.smtp),
          },
        }),
        undefined,
      );

      logger.info(
        {
          requestId,
          userId: auth.user.id,
          to: body.to,
          queued: result.queued,
        },
        "Email send route queued request",
      );

      return result;
    },
    {
      auth: true,
      body: EmailModel.sendBody,
      response: {
        200: EmailModel.sendResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Emails"], summary: "Queue an email for sending" },
    },
  );
