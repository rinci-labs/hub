import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel, ErrorResponses } from "../../libs/errors";
import { AuthManager } from "./service";
import { AuthModel, type AuthModel as AuthModelType } from "./schema";

export const authController = new Elysia({ prefix: "/auth" })
  .post(
    "/register",
    async ({ request, body }): Promise<AuthModelType["registerResponse"]> => {
      const auth = await AuthManager.authenticate(request);
      if (!auth) throw ErrorResponses.unauthorized();
      return AuthManager.register(auth, body);
    },
    {
      body: AuthModel.registerBody,
      response: {
        200: AuthModel.registerResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        409: ErrorModel.conflict,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "Add a user to the current tenant and issue an API key",
        description: "Requires the tenant admin or owner role (or a platform admin).",
      },
    },
  )
  .post(
    "/login",
    ({ request }): Promise<AuthModelType["meResponse"]> => AuthManager.login(request),
    {
      response: {
        200: AuthModel.meResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Auth"], summary: "Login with an API key token" },
    },
  )
  .use(authHub)
  .get(
    "/me",
    ({ auth }): AuthModelType["meResponse"] => {
      AuthManager.requireScope(auth, "user");
      return AuthManager.toMeResponse(auth);
    },
    {
      auth: true,
      response: {
        200: AuthModel.meResponse,
        401: ErrorModel.unauthorized,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
      },
      detail: { tags: ["Auth"], summary: "Current authenticated user" },
    },
  )
  .get(
    "/api-keys",
    ({ auth, query }): Promise<AuthModelType["listApiKeysResponse"]> => {
      AuthManager.requireScope(auth, "user");
      return AuthManager.listApiKeys(auth, query.all === true);
    },
    {
      auth: true,
      query: AuthModel.listApiKeysQuery,
      response: {
        200: AuthModel.listApiKeysResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        404: ErrorModel.notFound,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "List API keys",
        description:
          "The caller's own keys in the current tenant. Tenant admins, owners and platform admins may pass all=true for every key in the tenant. Tokens and hashes are never returned.",
      },
    },
  )
  .post(
    "/api-keys",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      AuthManager.assertCallerMayCreateKey(auth, body.scopes);
      return AuthManager.createApiKey(auth, body);
    },
    {
      auth: true,
      body: AuthModel.createApiKeyBody,
      response: {
        200: AuthModel.createApiKeyResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        429: ErrorModel.badRequest,
        404: ErrorModel.notFound,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "Create an API key for the current user",
      },
    },
  )
  .patch(
    "/api-keys/:id",
    ({ auth, params, body }): Promise<AuthModelType["apiKeySummary"]> => {
      AuthManager.requireScope(auth, "user");
      return AuthManager.updateApiKey(auth, params.id, body);
    },
    {
      auth: true,
      params: AuthModel.apiKeyParams,
      body: AuthModel.updateApiKeyBody,
      response: {
        200: AuthModel.apiKeySummary,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        404: ErrorModel.notFound,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "Change an API key's name, scopes or expiry",
        description:
          "Same access as revoke. Only platform admins may add the * scope; an API key caller may only add scopes it has.",
      },
    },
  )
  .delete(
    "/api-keys/:id",
    ({ auth, params }): Promise<AuthModelType["revokeApiKeyResponse"]> => {
      AuthManager.requireScope(auth, "user");
      return AuthManager.revokeApiKey(auth, params.id);
    },
    {
      auth: true,
      params: AuthModel.apiKeyParams,
      response: {
        200: AuthModel.revokeApiKeyResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        404: ErrorModel.notFound,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "Revoke an API key",
      },
    },
  )
  .post(
    "/api-keys/:id/renew",
    ({ auth, params }): Promise<AuthModelType["renewApiKeyResponse"]> => {
      AuthManager.requireScope(auth, "user");
      return AuthManager.renewApiKey(auth, params.id);
    },
    {
      auth: true,
      params: AuthModel.apiKeyParams,
      response: {
        200: AuthModel.renewApiKeyResponse,
        400: ErrorModel.badRequest,
        401: ErrorModel.unauthorized,
        403: ErrorModel.forbidden,
        404: ErrorModel.notFound,
        429: ErrorModel.badRequest,
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: {
        tags: ["Auth"],
        summary: "Renew an API key",
      },
    },
  );
