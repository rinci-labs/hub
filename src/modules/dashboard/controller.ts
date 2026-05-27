import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { AuthRepository } from "../auth/repository";
import { AuthManager } from "../auth/service";
import type { AuthContext } from "../auth/types";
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
  );
