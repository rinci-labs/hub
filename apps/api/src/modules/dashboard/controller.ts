import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { AuthRepository } from "../auth/repository";
import { AuthManager } from "../auth/service";
import type { AuthContext } from "../auth/types";
import { EmailService } from "../email/service";
import { DashboardModel } from "./schema";

function resolveScopeUserId(auth: AuthContext, scope: "mine" | "all") {
  AuthManager.requireScope(auth, "user");
  if (scope === "mine") return auth.user.id;
  AuthManager.requireManager(auth);
  return undefined;
}

function toIsoString(value: Date): string {
  return value.toISOString();
}

function toNullableIsoString(value: Date | null): string | null {
  return value ? toIsoString(value) : null;
}

function canManage(auth: AuthContext): boolean {
  return (
    auth.scopes.includes("*") ||
    auth.user.role === "admin" ||
    auth.user.role === "manager" ||
    auth.user.role === "service"
  );
}

function metadataString(
  metadata: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = metadata[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export const dashboardController = new Elysia({ prefix: "/dashboard" })
  .use(authHub)
  .get(
    "/",
    async ({ auth, query }) => {
      const userId = resolveScopeUserId(auth, query.scope);
      const dashboard = await AuthRepository.safe(
        AuthRepository.getDashboard(userId),
        null,
      );
      if (!dashboard) throw ErrorResponses.serviceUnavailable("Database");
      return {
        ...dashboard,
        recentUsage: dashboard.recentUsage.map((event) => ({
          ...event,
          createdAt: toIsoString(event.createdAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query,
      response: {
        200: DashboardModel.summaryResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: { tags: ["Dashboard"], summary: "API usage dashboard summary" },
    },
  )
  .get(
    "/users",
    async ({ auth, query }) => {
      AuthManager.requireManager(auth);
      const users = await AuthRepository.safe(
        AuthRepository.listUsers(query.limit),
        [],
      );
      return {
        users: users.map((user) => ({
          ...user,
          lastSeenAt: toNullableIsoString(user.lastSeenAt),
          createdAt: toIsoString(user.createdAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query.pick({ limit: true }),
      response: {
        200: DashboardModel.usersResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Dashboard"], summary: "Dashboard users" },
    },
  )
  .get(
    "/api-keys",
    async ({ auth, query }) => {
      AuthManager.requireManager(auth);
      const apiKeys = await AuthRepository.safe(
        AuthRepository.listApiKeys(query.limit),
        [],
      );
      return {
        apiKeys: apiKeys.map((apiKey) => ({
          ...apiKey,
          createdAt: toIsoString(apiKey.createdAt),
          lastUsedAt: toNullableIsoString(apiKey.lastUsedAt),
          expiresAt: toNullableIsoString(apiKey.expiresAt),
          revokedAt: toNullableIsoString(apiKey.revokedAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query.pick({ limit: true }),
      response: {
        200: DashboardModel.apiKeysResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Dashboard"], summary: "Dashboard API keys" },
    },
  )
  .get(
    "/analytics",
    async ({ auth, query }) => {
      const userId = resolveScopeUserId(auth, query.scope);
      const analytics = await AuthRepository.safe(
        AuthRepository.getAnalytics(userId),
        null,
      );
      if (!analytics) throw ErrorResponses.serviceUnavailable("Database");
      return {
        ...analytics,
        range: {
          since: toIsoString(analytics.range.since),
          until: toIsoString(analytics.range.until),
        },
      };
    },
    {
      auth: true,
      query: DashboardModel.query,
      response: {
        200: DashboardModel.analyticsResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: { tags: ["Dashboard"], summary: "Dashboard analytics" },
    },
  )
  .get(
    "/usage",
    async ({ auth, query }) => {
      const userId = resolveScopeUserId(auth, query.scope);
      const usage = await AuthRepository.safe(
        AuthRepository.listUsage(userId, query.limit),
        [],
      );
      return {
        usage: usage.map((event) => ({
          ...event,
          createdAt: toIsoString(event.createdAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query,
      response: {
        200: DashboardModel.usageResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Dashboard"], summary: "API usage events" },
    },
  )
  .get(
    "/logs",
    async ({ auth, query }) => {
      const userId = resolveScopeUserId(auth, query.scope);
      const logs = await AuthRepository.safe(
        AuthRepository.listLogs(userId, query.limit),
        [],
      );
      return {
        logs: logs.map((log) => ({
          ...log,
          createdAt: toIsoString(log.createdAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query,
      response: {
        200: DashboardModel.logsResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Dashboard"], summary: "Application logs" },
    },
  )
  .get(
    "/email-events",
    async ({ auth, query }) => {
      const userId = resolveScopeUserId(auth, query.scope);
      const emailEvents = await AuthRepository.safe(
        AuthRepository.listEmailEvents(userId, query.limit),
        [],
      );
      return {
        emailEvents: emailEvents.map((event) => ({
          ...event,
          createdAt: toIsoString(event.createdAt),
        })),
      };
    },
    {
      auth: true,
      query: DashboardModel.query,
      response: {
        200: DashboardModel.emailEventsResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Dashboard"], summary: "Email send events" },
    },
  )
  .post(
    "/email-events/:id/resend",
    async ({ auth, params, request }) => {
      AuthManager.requireScope(auth, "emails:send");
      const event = await AuthRepository.safe(
        AuthRepository.findEmailEventById(
          params.id,
          canManage(auth) ? undefined : auth.user.id,
        ),
        null,
      );

      if (!event) throw ErrorResponses.notFound("Email event");
      if (event.status !== "failed") {
        throw ErrorResponses.validationError("Only failed email events can be resent");
      }

      const body = metadataString(event.metadata, "body");
      if (!body) {
        throw ErrorResponses.validationError(
          "Stored email event does not include a resendable body",
        );
      }

      const requestId = AuthManager.getRequestId(request);
      await EmailService.send(
        {
          to: event.to,
          subject: event.subject,
          body,
          from: metadataString(event.metadata, "from"),
          account: metadataString(event.metadata, "account"),
        },
        { requestId, auth },
      );

      await AuthRepository.safe(
        AuthRepository.recordEmailEvent({
          auth,
          requestId,
          to: event.to,
          subject: event.subject,
          status: "queued",
          provider: null,
          messageId: null,
          error: null,
          metadata: {
            resentFromEventId: event.id,
            body,
            from: metadataString(event.metadata, "from") ?? null,
            account: metadataString(event.metadata, "account") ?? null,
          },
        }),
        undefined,
      );

      return { queued: true as const, sourceEventId: event.id };
    },
    {
      auth: true,
      params: DashboardModel.emailEventParams,
      response: {
        200: DashboardModel.resendEmailEventResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        404: ErrorModel.notFound,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: { tags: ["Dashboard"], summary: "Resend a failed email event" },
    },
  );
