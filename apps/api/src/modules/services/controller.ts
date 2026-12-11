import { Elysia } from "elysia";
import { ErrorModel } from "../../libs/errors";
import { authHub } from "../../middleware";
import { AuthManager } from "../auth/service";
import { ServiceModel } from "./schema";
import { ServiceGateway } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  404: ErrorModel.notFound,
  409: ErrorModel.conflict,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["Services"];

/**
 * Service gateway: call outside APIs (Firecrawl, Tavily, a custom service...)
 * through the tenant's accounts, with failover between accounts, quotas and
 * usage metering. Callers never see the accounts' keys.
 */
export const servicesController = new Elysia({ prefix: "/services" })
  .use(authHub)
  .get(
    "/catalog",
    ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return ServiceGateway.catalog();
    },
    {
      auth: true,
      response: { 200: ServiceModel.catalogResponse, ...errors },
      detail: { tags, summary: "Services with built-in presets" },
    },
  )
  .get(
    "/accounts",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { accounts: await ServiceGateway.listAccounts(auth) };
    },
    {
      auth: true,
      response: { 200: ServiceModel.accountsResponse, ...errors },
      detail: { tags, summary: "List the tenant's service accounts (keys are never returned)" },
    },
  )
  .post(
    "/accounts",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return ServiceGateway.createAccount(auth, body);
    },
    {
      auth: true,
      body: ServiceModel.createAccountBody,
      response: { 200: ServiceModel.account, ...errors },
      detail: {
        tags,
        summary: "Add a service account",
        description:
          "Several accounts may serve one service: lower priority is tried first, equal priorities take turns. " +
          "A service without a preset needs config.baseUrl. Tenants other than the default may only use public addresses.",
      },
    },
  )
  .patch(
    "/accounts/:id",
    ({ auth, params, body }) => {
      AuthManager.requireScope(auth, "user");
      return ServiceGateway.updateAccount(auth, params.id, body);
    },
    {
      auth: true,
      params: ServiceModel.idParams,
      body: ServiceModel.updateAccountBody,
      response: { 200: ServiceModel.account, ...errors },
      detail: { tags, summary: "Update a service account" },
    },
  )
  .delete(
    "/accounts/:id",
    async ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      await ServiceGateway.removeAccount(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: ServiceModel.idParams,
      response: { 200: ServiceModel.deletedResponse, ...errors },
      detail: { tags, summary: "Delete a service account" },
    },
  )
  .all(
    "/:service/*",
    ({ auth, params, request }) =>
      ServiceGateway.proxy(auth, params.service, params["*"] ?? "", request, AuthManager.getRequestId(request)),
    {
      auth: true,
      parse: "none",
      detail: {
        tags,
        summary: "Call a service through the tenant's accounts",
        description:
          "Forwards method, path, query, headers and body to the service with an account's key in place. " +
          "On 401, 402, 403 or 429 (any method), or a 5xx for GET/HEAD/OPTIONS, the next account is tried. " +
          "Response headers x-hub-service-account and x-hub-attempts say which account answered. Needs the services:invoke scope.",
      },
    },
  );
