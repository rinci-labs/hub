import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { AuthManager } from "../auth/service";
import { requireScopeOrTenantAdmin } from "../tenants/policy";
import { AiModel } from "./schema";
import { AiService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  404: ErrorModel.notFound,
  409: ErrorModel.conflict,
  429: ErrorModel.badRequest,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["AI"];

/**
 * AI gateway: one API in front of Anthropic, OpenAI-compatible servers and
 * Gemini, routed per tenant with fallback, quotas and usage metering.
 */
export const aiController = new Elysia({ prefix: "/ai" })
  .use(authHub)
  .post(
    "/chat",
    ({ auth, body, request }) => {
      requireScopeOrTenantAdmin(auth, "ai:invoke");
      return AiService.chat(auth, body, AuthManager.getRequestId(request));
    },
    {
      auth: true,
      body: AiModel.chatBody,
      response: { 200: AiModel.chatResponse, ...errors },
      detail: {
        tags,
        summary: "Chat completion",
        description:
          "Routes to the tenant's AI providers (by priority) and then platform providers when allowed. " +
          "`fallbackModels` are tried in order when a provider fails with a rate limit, outage or auth error.",
      },
    },
  )
  .post(
    "/chat/stream",
    ({ auth, body, request }) => {
      requireScopeOrTenantAdmin(auth, "ai:invoke");
      return AiService.chatStream(auth, body, request, AuthManager.getRequestId(request));
    },
    {
      auth: true,
      body: AiModel.chatBody,
      detail: {
        tags,
        summary: "Streaming chat completion (server-sent events)",
        description:
          "Events: `start` {provider, model}, `delta` {text} while text arrives, then `done` with the " +
          "same body as POST /ai/chat, or `error` {code, message}.",
      },
    },
  )
  .get(
    "/models",
    ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return AiService.models(auth);
    },
    {
      auth: true,
      response: { 200: AiModel.modelsResponse, ...errors },
      detail: { tags, summary: "AI providers and models this tenant can use" },
    },
  )
  .get(
    "/providers",
    async ({ auth }) => {
      AuthManager.requireScope(auth, "user");
      return { providers: await AiService.listProviders(auth) };
    },
    {
      auth: true,
      response: { 200: AiModel.providersResponse, ...errors },
      detail: { tags, summary: "List the tenant's AI providers (keys are never returned)" },
    },
  )
  .post(
    "/providers",
    ({ auth, body }) => {
      AuthManager.requireScope(auth, "user");
      return AiService.createProvider(auth, body);
    },
    {
      auth: true,
      body: AiModel.createProviderBody,
      response: { 200: AiModel.provider, ...errors },
      detail: {
        tags,
        summary: "Add an AI provider",
        description:
          "type `openai` covers any OpenAI-compatible server (OpenRouter, Groq, vLLM, Ollama) via config.baseUrl. " +
          "Lower priority is tried first. Tenants other than the default may only use public base URLs.",
      },
    },
  )
  .patch(
    "/providers/:id",
    ({ auth, params, body }) => {
      AuthManager.requireScope(auth, "user");
      return AiService.updateProvider(auth, params.id, body);
    },
    {
      auth: true,
      params: AiModel.idParams,
      body: AiModel.updateProviderBody,
      response: { 200: AiModel.provider, ...errors },
      detail: { tags, summary: "Update an AI provider" },
    },
  )
  .delete(
    "/providers/:id",
    async ({ auth, params }) => {
      AuthManager.requireScope(auth, "user");
      await AiService.removeProvider(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: AiModel.idParams,
      response: { 200: AiModel.deletedResponse, ...errors },
      detail: { tags, summary: "Delete an AI provider" },
    },
  );
