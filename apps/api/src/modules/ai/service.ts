import { env } from "../../config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../../db/schema";
import { AppError, ErrorCode, ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { assertPublicUrl, BlockedDestinationError } from "../../libs/outbound";
import { getSecretBox } from "../../libs/secrets";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { effectiveSettings, requireTenant, requireTenantRole } from "../tenants/policy";
import { TenantQuota } from "../tenants/quota";
import { UsageMeter, costMicros } from "../usage/meter";
import { ADAPTERS } from "./adapters";
import { AiProviderRepository, type DbTenantAiProvider } from "./repository";
import {
  AI_PROVIDER_NAMES,
  aiProviderSecretAad,
  planAiRoutes,
  platformProviders,
  type AiRoute,
} from "./routing";
import type { AiModel } from "./schema";
import { ProviderError, type ChatRequest, type ChatResult } from "./types";

export interface TenantRef {
  id: string;
  settings: TenantSettings;
}

export interface CallMeta {
  userId?: string | null;
  requestId?: string | null;
  /** Workflow run id (or other reference) the call belongs to. */
  refId?: string | null;
  signal?: AbortSignal;
}

export interface ChatOutcome {
  result: ChatResult;
  route: AiRoute;
  latencyMs: number;
  attempts: Array<{ provider: string; model: string; error: string }>;
}

/** Errors caused by the request itself fail the same way everywhere: don't fall back. */
function shouldFallBack(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  return error.status === null || ![400, 413, 422].includes(error.status);
}

function routeLabel(route: AiRoute): string {
  return route.source === "tenant" ? `tenant:${route.name}` : route.provider;
}

/** Tenants other than the default may only reach public provider endpoints. */
async function assertRouteAllowed(tenantId: string, route: AiRoute): Promise<void> {
  if (route.source !== "tenant" || tenantId === DEFAULT_TENANT_ID) return;
  try {
    await assertPublicUrl(route.connection.baseUrl);
  } catch (error) {
    if (error instanceof BlockedDestinationError) {
      throw new ProviderError(route.provider, error.message, 400, false);
    }
    throw error;
  }
}

function toChatRequest(input: AiModel["chatBody"]): Omit<ChatRequest, "model"> {
  const messages = input.messages?.length
    ? input.messages
    : [{ role: "user" as const, content: input.prompt ?? "" }];
  return {
    messages,
    system: input.system,
    maxTokens: input.maxTokens,
    temperature: input.temperature,
    topP: input.topP,
    stop: input.stop,
    json: input.json,
  };
}

function modelList(input: Pick<AiModel["chatBody"], "model" | "fallbackModels">): string[] {
  return [...(input.model ? [input.model] : []), ...(input.fallbackModels ?? [])];
}

function parseJsonText(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

export function toChatResponse(outcome: ChatOutcome, json: boolean | undefined): AiModel["chatResponse"] {
  const { result, route } = outcome;
  const cost = costMicros(route.pricing, result.usage.inputTokens, result.usage.outputTokens);
  return {
    text: result.text,
    ...(json ? { json: parseJsonText(result.text) ?? null } : {}),
    model: result.model,
    provider: route.provider,
    providerName: route.name,
    source: route.source,
    finishReason: result.finishReason,
    usage: {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.inputTokens + result.usage.outputTokens,
    },
    costUsd: cost === null ? null : cost / 1_000_000,
    latencyMs: outcome.latencyMs,
    attempts: outcome.attempts,
  };
}

async function meter(
  tenant: TenantRef,
  route: AiRoute,
  meta: CallMeta,
  outcome: { result?: ChatResult; error?: string; durationMs: number; stream: boolean; attempt: number },
): Promise<void> {
  const usage = outcome.result?.usage ?? { inputTokens: 0, outputTokens: 0 };
  await Promise.all([
    UsageMeter.record({
      tenantId: tenant.id,
      kind: "ai",
      provider: routeLabel(route),
      model: outcome.result?.model ?? route.model,
      units: outcome.result ? 1 : 0,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costMicros: outcome.result ? costMicros(route.pricing, usage.inputTokens, usage.outputTokens) : null,
      success: Boolean(outcome.result),
      durationMs: outcome.durationMs,
      refId: meta.refId ?? null,
      userId: meta.userId ?? null,
      requestId: meta.requestId ?? null,
      // attempt: 1 for the first route tried; a success with attempt > 1 is a fallback.
      metadata: {
        source: route.source,
        stream: outcome.stream,
        attempt: outcome.attempt,
        ...(outcome.error ? { error: outcome.error.slice(0, 500) } : {}),
      },
    }),
    TenantQuota.addAiTokens(tenant, usage.inputTokens + usage.outputTokens),
  ]);
}

function allRoutesFailed(attempts: ChatOutcome["attempts"], lastError: unknown): AppError {
  if (lastError instanceof AppError) return lastError;
  const detail = attempts.map((attempt) => `${attempt.provider}/${attempt.model}: ${attempt.error}`).join("; ");
  if (lastError instanceof ProviderError && !shouldFallBack(lastError)) {
    return ErrorResponses.validationError(detail || lastError.message);
  }
  return new AppError(ErrorCode.SERVICE_UNAVAILABLE, 503, `All AI providers failed: ${detail}`);
}

async function plan(tenant: TenantRef, models: string[]): Promise<AiRoute[]> {
  const { routes, emptyReason } = await planAiRoutes({ tenantId: tenant.id, settings: tenant.settings, models });
  if (routes.length === 0) throw ErrorResponses.validationError(emptyReason ?? "No AI route available");
  return routes;
}

export const AiService = {
  /**
   * Run one chat completion for a tenant: quota, routing with fallback,
   * metering. Used by the HTTP gateway and by workflow LLM steps.
   */
  async complete(
    tenant: TenantRef,
    models: string[],
    request: Omit<ChatRequest, "model">,
    meta: CallMeta = {},
  ): Promise<ChatOutcome> {
    await TenantQuota.consumeAiRequest(tenant);
    const routes = await plan(tenant, models);
    const attempts: ChatOutcome["attempts"] = [];
    let lastError: unknown;

    for (const [index, route] of routes.entries()) {
      const startedAt = performance.now();
      try {
        await assertRouteAllowed(tenant.id, route);
        const result = await ADAPTERS[route.provider].complete(
          { ...request, model: route.model },
          route.connection,
          meta.signal,
        );
        const latencyMs = Math.round(performance.now() - startedAt);
        await meter(tenant, route, meta, { result, durationMs: latencyMs, stream: false, attempt: index + 1 });
        logger.info(
          {
            provider: routeLabel(route),
            model: result.model,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            latencyMs,
          },
          "AI call completed",
        );
        return { result, route, latencyMs, attempts };
      } catch (error) {
        if (meta.signal?.aborted) throw error;
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        attempts.push({ provider: routeLabel(route), model: route.model, error: message });
        await meter(tenant, route, meta, {
          error: message,
          durationMs: performance.now() - startedAt,
          stream: false,
          attempt: index + 1,
        });
        logger.warn({ provider: routeLabel(route), model: route.model, err: error }, "AI provider call failed");
        if (!shouldFallBack(error)) break;
      }
    }
    throw allRoutesFailed(attempts, lastError);
  },

  async chat(auth: AuthContext, input: AiModel["chatBody"], requestId?: string): Promise<AiModel["chatResponse"]> {
    const tenant = requireTenant(auth);
    const outcome = await this.complete(tenant, modelList(input), toChatRequest(input), {
      userId: auth.user.id,
      requestId,
    });
    return toChatResponse(outcome, input.json);
  },

  /**
   * Server-sent events: `delta` events while text arrives, then one `done`
   * event carrying the same body as POST /ai/chat, or an `error` event.
   * Falls back to the next provider only until the first byte is sent.
   */
  async chatStream(
    auth: AuthContext,
    input: AiModel["chatBody"],
    request: Request,
    requestId?: string,
  ): Promise<Response> {
    const tenant = requireTenant(auth);
    await TenantQuota.consumeAiRequest(tenant);
    const routes = await plan(tenant, modelList(input));
    const chatRequest = toChatRequest(input);
    const meta: CallMeta = { userId: auth.user.id, requestId, signal: request.signal };
    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) =>
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const attempts: ChatOutcome["attempts"] = [];
        let lastError: unknown;
        for (const [index, route] of routes.entries()) {
          const startedAt = performance.now();
          let started = false;
          try {
            await assertRouteAllowed(tenant.id, route);
            for await (const event of ADAPTERS[route.provider].stream(
              { ...chatRequest, model: route.model },
              route.connection,
              meta.signal,
            )) {
              if (event.type === "delta") {
                if (!started) send(controller, "start", { provider: route.provider, providerName: route.name, model: route.model });
                started = true;
                send(controller, "delta", { text: event.text });
                continue;
              }
              const latencyMs = Math.round(performance.now() - startedAt);
              await meter(tenant, route, meta, { result: event.result, durationMs: latencyMs, stream: true, attempt: index + 1 });
              send(controller, "done", toChatResponse({ result: event.result, route, latencyMs, attempts }, input.json));
              controller.close();
              return;
            }
            throw new ProviderError(route.provider, "Stream ended without a result", null, true);
          } catch (error) {
            if (request.signal.aborted) {
              controller.close();
              return;
            }
            lastError = error;
            const message = error instanceof Error ? error.message : String(error);
            attempts.push({ provider: routeLabel(route), model: route.model, error: message });
            await meter(tenant, route, meta, { error: message, durationMs: performance.now() - startedAt, stream: true, attempt: index + 1 });
            logger.warn({ provider: routeLabel(route), model: route.model, err: error }, "AI stream failed");
            if (started || !shouldFallBack(error)) break;
          }
        }
        const failure = allRoutesFailed(attempts, lastError);
        send(controller, "error", { code: failure.code, message: failure.message, attempts });
        controller.close();
      },
    });

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  },

  /** What this tenant can call: its providers and the platform ones it may use. */
  async models(auth: AuthContext): Promise<AiModel["modelsResponse"]> {
    const tenant = requireTenant(auth);
    const settings = effectiveSettings(tenant.id, tenant.settings);
    const rows = await AiProviderRepository.list(tenant.id);
    return {
      defaultModel: env.AI_DEFAULT_MODEL ?? null,
      providers: [
        ...rows
          .filter((row) => row.enabled)
          .map((row) => ({
            source: "tenant" as const,
            name: row.name,
            type: row.type,
            models: row.config.models ?? [],
            defaultModel: row.config.defaultModel ?? null,
          })),
        ...(settings.allowPlatformAi ? platformProviders() : []).map((provider) => ({
          source: "platform" as const,
          name: provider,
          type: provider,
          models: [],
          defaultModel: null,
        })),
      ],
    };
  },

  // ------------------------------------------------- tenant provider admin

  async listProviders(auth: AuthContext): Promise<AiModel["provider"][]> {
    const tenant = requireTenantRole(auth, "admin");
    return (await AiProviderRepository.list(tenant.id)).map(toProviderResponse);
  },

  async createProvider(auth: AuthContext, input: AiModel["createProviderBody"]): Promise<AiModel["provider"]> {
    const tenant = requireTenantRole(auth, "admin");
    await assertBaseUrlAllowed(tenant.id, input.config.baseUrl);
    const box = secretBox();
    const id = crypto.randomUUID();
    try {
      const row = await AiProviderRepository.create({
        id,
        tenantId: tenant.id,
        name: input.name,
        type: input.type,
        priority: input.priority,
        enabled: input.enabled,
        config: input.config,
        secretCiphertext: box.encrypt(input.secret, aiProviderSecretAad(tenant.id, id)),
      });
      await audit(auth, tenant.id, "ai_provider_added", { providerId: id, type: input.type });
      return toProviderResponse(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`An AI provider named "${input.name}" already exists`);
      throw error;
    }
  },

  async updateProvider(
    auth: AuthContext,
    id: string,
    input: AiModel["updateProviderBody"],
  ): Promise<AiModel["provider"]> {
    const tenant = requireTenantRole(auth, "admin");
    if (input.config) await assertBaseUrlAllowed(tenant.id, input.config.baseUrl);
    const existing = await AiProviderRepository.find(tenant.id, id);
    if (!existing) throw ErrorResponses.notFound("AI provider");
    try {
      const updated = await AiProviderRepository.update(tenant.id, id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.config !== undefined ? { config: input.config } : {}),
        ...(input.secret ? { secretCiphertext: secretBox().encrypt(input.secret, aiProviderSecretAad(tenant.id, id)) } : {}),
      });
      if (!updated) throw ErrorResponses.notFound("AI provider");
      await audit(auth, tenant.id, "ai_provider_updated", {
        providerId: id,
        fields: Object.keys(input).filter((key) => key !== "secret").concat(input.secret ? ["secret"] : []),
      });
      return toProviderResponse(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`An AI provider named "${input.name}" already exists`);
      throw error;
    }
  },

  async removeProvider(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    if (!(await AiProviderRepository.remove(tenant.id, id))) throw ErrorResponses.notFound("AI provider");
    await audit(auth, tenant.id, "ai_provider_removed", { providerId: id });
  },
};

export function toProviderResponse(row: DbTenantAiProvider): AiModel["provider"] {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    priority: row.priority,
    enabled: row.enabled,
    config: row.config,
    hasSecret: Boolean(row.secretCiphertext),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function secretBox() {
  const box = getSecretBox(env.TENANT_SECRET_KEY);
  if (!box) throw ErrorResponses.serviceUnavailable("Tenant provider storage (TENANT_SECRET_KEY is not configured)");
  return box;
}

async function assertBaseUrlAllowed(tenantId: string, baseUrl: string | undefined): Promise<void> {
  if (!baseUrl || tenantId === DEFAULT_TENANT_ID) return;
  try {
    await assertPublicUrl(baseUrl);
  } catch (error) {
    if (error instanceof BlockedDestinationError) throw ErrorResponses.validationError(error.message);
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "23505") return true;
    current = record.cause;
  }
  return false;
}

async function audit(auth: AuthContext, tenantId: string, action: string, metadata: Record<string, unknown>) {
  logger.info({ tenantId, action, ...metadata }, "Tenant change");
  await AuthRepository.safe(
    AuthRepository.recordLog({ level: "info", message: `tenant.${action}`, tenantId, userId: auth.user.id, metadata }),
    undefined,
  );
}

export { AI_PROVIDER_NAMES };
