import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { AuthRepository, type ScopeFilter } from "../auth/repository";
import { AuthManager } from "../auth/service";
import { requireScopeOrTenantAdmin } from "../tenants/policy";
import type { AuthContext } from "../auth/types";
import { EmailService } from "../email/service";
import { DashboardModel } from "./schema";
import { DashboardStreamService } from "./service";

/**
 * Dashboard data is always limited to the caller's tenant. "mine" narrows it
 * to the caller's own activity; "all" (tenant admins) shows the whole tenant.
 */
function resolveScope(auth: AuthContext, scope: "mine" | "all"): ScopeFilter {
  AuthManager.requireScope(auth, "user");
  const tenant = AuthManager.requireTenant(auth);
  if (scope === "mine") return { tenantId: tenant.id, userId: auth.user.id };
  AuthManager.requireManager(auth);
  return { tenantId: tenant.id };
}

function toIsoString(value: Date): string {
  return value.toISOString();
}

function toNullableIsoString(value: Date | null): string | null {
  return value ? toIsoString(value) : null;
}

function canManage(auth: AuthContext): boolean {
  try {
    AuthManager.requireManager(auth);
    return true;
  } catch {
    return false;
  }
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
      const scope = resolveScope(auth, query.scope);
      const dashboard = await AuthRepository.safe(
        AuthRepository.getDashboard(scope),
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
      const tenant = AuthManager.requireManager(auth);
      const users = await AuthRepository.safe(
        AuthRepository.listTenantUsers(tenant.id, query.limit),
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
      const tenant = AuthManager.requireManager(auth);
      const apiKeys = await AuthRepository.safe(
        AuthRepository.listApiKeys(tenant.id, query.limit),
        [],
      );
      return {
        apiKeys: apiKeys.map((apiKey) => ({
          ...apiKey,
          // Inner join on users: always set for listed keys.
          userId: apiKey.userId ?? "",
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
      const scope = resolveScope(auth, query.scope);
      const analytics = await AuthRepository.safe(
        AuthRepository.getAnalytics(scope),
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
      const scope = resolveScope(auth, query.scope);
      const usage = await AuthRepository.safe(
        AuthRepository.listUsage(scope, query.limit),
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
      const scope = resolveScope(auth, query.scope);
      const logs = await AuthRepository.safe(
        AuthRepository.listLogs(scope, query.limit),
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
      const scope = resolveScope(auth, query.scope);
      const emailEvents = await AuthRepository.safe(
        AuthRepository.listEmailEvents(scope, query.limit),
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
  .get(
    "/stream",
    ({ auth, request }) => DashboardStreamService.open(auth, request),
    {
      auth: true,
      detail: {
        tags: ["Dashboard"],
        summary: "Realtime change signals (server-sent events)",
        description:
          "Signals for the caller's current tenant: `ready` once subscribed, then `email`, `log`, " +
          "`usage` and `workflow` events with data `{v, type, tenantId, userId?, id?, status?, at}`. " +
          "Members only get signals for their own activity. A `: ping` comment is sent every 25 s. " +
          "Answers 503 when Redis is not available and 429 past 5 open streams per user.",
      },
    },
  )
  .post(
    "/email-events/:id/resend",
    async ({ auth, params, request }) => {
      requireScopeOrTenantAdmin(auth, "emails:send");
      const event = await AuthRepository.safe(
        AuthRepository.findEmailEventById(params.id, {
          tenantId: AuthManager.requireTenant(auth).id,
          userId: canManage(auth) ? undefined : auth.user.id,
        }),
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
