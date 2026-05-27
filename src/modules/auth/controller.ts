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
      AuthManager.requireManager(auth);
      return AuthManager.register(body);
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
        500: ErrorModel.internal,
        503: ErrorModel.serviceUnavailable,
      },
      detail: { tags: ["Auth"], summary: "Register a user and issue an API key" },
    },
  )
  .post(
    "/login",
    ({ body }): Promise<AuthModelType["meResponse"]> => AuthManager.login(body),
    {
      body: AuthModel.loginBody,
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
  .post(
    "/api-keys",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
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
  );
