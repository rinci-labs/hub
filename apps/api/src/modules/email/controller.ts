import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { EmailProviderConfigStore } from "../../config/email-providers";
import { EmailService, normalizeResendPayload, type RenderedSendBody } from "./service";
import { TemplateService, type RenderedForSend } from "../templates/service";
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
      const tenant = requireScopeOrTenantAdmin(auth, "emails:send");
      const requestId = AuthManager.getRequestId(request);
      const idempotencyKey = request.headers.get("idempotency-key")
        ?? request.headers.get("x-idempotency-key");
      let payload: RenderedSendBody = normalizeResendPayload(body);
      let template: RenderedForSend["template"] | null = null;
      if (body.template) {
        // Rendered now: the queued job holds the final content, so later
        // template edits do not change it.
        const rendered = await TemplateService.renderForSend(
          tenant,
          body.template.id,
          body.template.variables ?? {},
          payload.to,
        );
        payload = { ...payload, subject: rendered.subject, body: rendered.text, html: rendered.html };
        template = rendered.template;
      }
      const id = `email_${crypto.randomUUID().replaceAll("-", "")}`;

      logger.info(
        {
          authMethod: auth.method,
          to: payload.to,
          bodyContainsHtml: Boolean(payload.html ?? body.html),
          template: template?.slug ?? null,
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
            hasHtml: Boolean(payload.html ?? body.html),
            tags: body.tags ?? [],
            compatibleApi: "resend",
            ...(template ? { template } : {}),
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
        404: ErrorModel.notFound,
        422: ErrorModel.unprocessable,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Emails"],
        summary: "Send an email with a Resend-compatible payload",
        description:
          "Accepts the common Resend POST /emails shape and queues delivery through the configured Hub providers. Instead of subject, html and text, `template: { id, variables }` renders a stored email template (id or slug) when the request is made; missing required variables answer 422.",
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
      const tenant = requireScopeOrTenantAdmin(auth, "emails:send");
      const requestId = AuthManager.getRequestId(request);
      const idempotencyKey = request.headers.get("x-idempotency-key");

      let payload: RenderedSendBody = {
        to: body.to,
        subject: body.subject ?? "",
        body: body.body ?? "",
        from: body.from,
        by: body.by,
        account: body.account,
        smtp: body.smtp,
      };
      let template: RenderedForSend["template"] | null = null;
      if (body.template) {
        // Rendered now, so later template edits do not change the queued email.
        const rendered = await TemplateService.renderForSend(
          tenant,
          body.template.id,
          body.template.variables ?? {},
          body.to,
        );
        payload = { ...payload, subject: rendered.subject, body: rendered.text, html: rendered.html };
        template = rendered.template;
      }
      // What a resend of this event sends: the HTML when there is one.
      const storedBody = payload.html ?? payload.body;

      logger.info(
        {
          authMethod: auth.method,
          to: payload.to,
          account: payload.account ?? null,
          bodyContainsHtml: /<[^>]+>/.test(storedBody),
          hasCustomFrom: Boolean(payload.from),
          hasAdhocSmtp: Boolean(payload.smtp),
          hasIdempotencyKey: Boolean(idempotencyKey),
          template: template?.slug ?? null,
        },
        "Email send route accepted request",
      );

      const result = await EmailService.send(payload, {
        requestId,
        idempotencyKey,
        auth,
      });

      await AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth,
          requestId,
          to: payload.to,
          subject: payload.subject,
          status: "queued",
          provider: null,
          messageId: null,
          error: null,
          metadata: {
            body: storedBody,
            from: payload.from ?? null,
            account: payload.account ?? null,
            hasHtml: /<[^>]+>/.test(storedBody),
            hasAdhocSmtp: Boolean(payload.smtp),
            ...(template ? { template } : {}),
          },
        }),
        undefined,
      );

      logger.debug({ to: payload.to, queued: result.queued }, "Email send route queued request");

      return result;
    },
    {
      auth: true,
      body: EmailModel.sendRequestBody,
      response: {
        200: EmailModel.sendResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        422: ErrorModel.unprocessable,
        500: ErrorModel.internal,
      },
      detail: {
        tags: ["Emails"],
        summary: "Queue an email for sending",
        description: "Send `subject` and `body`, or `template: { id, variables }` to render a stored email template.",
      },
    },
  );
