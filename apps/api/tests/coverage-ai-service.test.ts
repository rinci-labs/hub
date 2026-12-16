import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { DEFAULT_TENANT_ID, type TenantSettings } from "../src/db/schema";
import { AppError } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import { useOutboundResolverForTests } from "../src/libs/outbound";
import { useRedisClientForTests } from "../src/libs/redis";
import { getSecretBox } from "../src/libs/secrets";
import { ADAPTERS } from "../src/modules/ai/adapters";
import { AiProviderRepository, type DbTenantAiProvider } from "../src/modules/ai/repository";
import { aiProviderSecretAad } from "../src/modules/ai/routing";
import { AiService, toChatResponse, toProviderResponse } from "../src/modules/ai/service";
import { ProviderError, type ChatRequest, type ChatResult } from "../src/modules/ai/types";
import { AuthRepository } from "../src/modules/auth/repository";
import type { AuthContext, TenantRole } from "../src/modules/auth/types";
import { TenantQuota } from "../src/modules/tenants/quota";
import { UsageMeter, type UsageInput } from "../src/modules/usage/meter";

const SECRET_KEY = "coverage-tenant-secret-key-0123456789abcdef";
const ENV_KEYS = ["TENANT_SECRET_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "AI_DEFAULT_MODEL", "AI_PROVIDER_ORDER"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const originals = {
  repo: { ...AiProviderRepository },
  record: UsageMeter.record,
  recordLog: AuthRepository.recordLog,
  anthropic: ADAPTERS.anthropic.complete,
  openai: ADAPTERS.openai.complete,
  logger: { info: logger.info, warn: logger.warn, error: logger.error },
};

let metered: UsageInput[] = [];
let audits: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
let adapterCalls: Array<{ provider: string; request: ChatRequest; baseUrl: string; apiKey: string }> = [];

function setPlatformEnv() {
  process.env.TENANT_SECRET_KEY = SECRET_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-ant-platform";
  process.env.OPENAI_API_KEY = "sk-openai-platform";
  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_DEFAULT_MODEL;
  delete process.env.AI_PROVIDER_ORDER;
  resetEnvForTests();
}

beforeAll(() => {
  useRedisClientForTests(null);
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
});

beforeEach(() => {
  setPlatformEnv();
  metered = [];
  audits = [];
  adapterCalls = [];
  UsageMeter.record = async (input) => {
    metered.push(input);
  };
  AuthRepository.recordLog = async (input) => {
    audits.push({ message: input.message, metadata: input.metadata });
  };
  AiProviderRepository.listEnabled = async () => [];
  AiProviderRepository.list = async () => [];
});

afterEach(() => {
  Object.assign(AiProviderRepository, originals.repo);
  UsageMeter.record = originals.record;
  AuthRepository.recordLog = originals.recordLog;
  ADAPTERS.anthropic.complete = originals.anthropic;
  ADAPTERS.openai.complete = originals.openai;
  useOutboundResolverForTests(null);
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetEnvForTests();
  useRedisClientForTests(undefined);
  Object.assign(logger, originals.logger);
});

const result = (model: string, text = "hello"): ChatResult => ({
  text,
  model,
  finishReason: "stop",
  usage: { inputTokens: 10, outputTokens: 5 },
});

function stubAdapter(provider: "anthropic" | "openai", behaviour: (request: ChatRequest) => ChatResult | Error) {
  ADAPTERS[provider].complete = async (request, connection) => {
    adapterCalls.push({ provider, request, baseUrl: connection.baseUrl, apiKey: connection.apiKey });
    const outcome = behaviour(request);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
}

const tenantRef = (id = DEFAULT_TENANT_ID, settings: TenantSettings = {}) => ({
  id,
  settings: { aiRequestsPerMinute: 100_000, ...settings },
});

const request = { messages: [{ role: "user" as const, content: "hi" }] };

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected a rejection");
}

function row(tenantId: string, partial: Partial<DbTenantAiProvider> = {}): DbTenantAiProvider {
  const id = partial.id ?? crypto.randomUUID();
  return {
    id,
    tenantId,
    name: "main",
    type: "anthropic",
    priority: 0,
    enabled: true,
    config: {},
    secretCiphertext: getSecretBox(SECRET_KEY)!.encrypt("sk-tenant", aiProviderSecretAad(tenantId, id)),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    ...partial,
  };
}

// ---------------------------------------------------------------- complete

describe("AiService.complete", () => {
  it("falls back to the next route on a retryable error and meters both attempts", async () => {
    stubAdapter("anthropic", () => new ProviderError("anthropic", "overloaded", 529, true));
    stubAdapter("openai", (req) => result(req.model));

    const outcome = await AiService.complete(tenantRef(), ["claude-a", "gpt-b"], request, { requestId: "req-1", userId: "user-1" });

    expect(outcome.route).toMatchObject({ provider: "openai", source: "platform", model: "gpt-b" });
    expect(outcome.attempts).toEqual([{ provider: "anthropic", model: "claude-a", error: "overloaded" }]);
    expect(adapterCalls.map((call) => [call.provider, call.request.model, call.apiKey])).toEqual([
      ["anthropic", "claude-a", "sk-ant-platform"],
      ["openai", "gpt-b", "sk-openai-platform"],
    ]);
    expect(metered).toHaveLength(2);
    expect(metered[0]).toMatchObject({ kind: "ai", provider: "anthropic", model: "claude-a", units: 0, success: false, costMicros: null, requestId: "req-1" });
    expect(metered[0]!.metadata).toMatchObject({ source: "platform", stream: false, error: "overloaded", attempt: 1 });
    // The success after a failed attempt is recorded as attempt 2: a fallback.
    expect(metered[1]!.metadata).toMatchObject({ attempt: 2 });
    expect(metered[1]).toMatchObject({ provider: "openai", model: "gpt-b", units: 1, success: true, inputTokens: 10, outputTokens: 5, userId: "user-1" });
  });

  it("does not fall back on errors caused by the request itself", async () => {
    stubAdapter("anthropic", () => new ProviderError("anthropic", "prompt too long", 400, false));
    stubAdapter("openai", (req) => result(req.model));

    const error = await rejection(AiService.complete(tenantRef(), ["claude-a", "gpt-b"], request));
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("anthropic/claude-a: prompt too long");
    expect(adapterCalls.map((call) => call.provider)).toEqual(["anthropic"]);
  });

  it("answers 503 listing every attempt when all routes fail", async () => {
    stubAdapter("anthropic", () => new ProviderError("anthropic", "rate limited", 429, true));
    stubAdapter("openai", () => new ProviderError("openai", "network down", null, true));

    const error = await rejection(AiService.complete(tenantRef(), ["claude-a", "gpt-b"], request));
    expect(error.statusCode).toBe(503);
    expect(error.message).toBe("All AI providers failed: anthropic/claude-a: rate limited; openai/gpt-b: network down");
  });

  it("stops at an unexpected (non-provider) error and reports 503", async () => {
    stubAdapter("anthropic", () => new TypeError("cannot read x"));
    stubAdapter("openai", (req) => result(req.model));

    const error = await rejection(AiService.complete(tenantRef(), ["claude-a", "gpt-b"], request));
    expect(error.statusCode).toBe(503);
    expect(adapterCalls).toHaveLength(1);
  });

  it("rethrows as-is when the caller aborted", async () => {
    const controller = new AbortController();
    const aborted = new Error("aborted");
    stubAdapter("anthropic", () => {
      controller.abort();
      return aborted;
    });
    stubAdapter("openai", (req) => result(req.model));

    await expect(AiService.complete(tenantRef(), ["claude-a", "gpt-b"], request, { signal: controller.signal })).rejects.toBe(aborted);
    expect(adapterCalls).toHaveLength(1);
    expect(metered).toEqual([]);
  });

  it("explains when no model is given and no default is set", async () => {
    const error = await rejection(AiService.complete(tenantRef(), [], request));
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("No model given and AI_DEFAULT_MODEL is not set");
  });

  it("tells a new tenant without providers to add one", async () => {
    const error = await rejection(AiService.complete(tenantRef(`tenant-${crypto.randomUUID()}`), ["claude-a"], request));
    expect(error.message).toBe("This tenant has no AI providers; add one under /api/ai/providers");
  });

  it("checks the request quota before calling a provider", async () => {
    stubAdapter("anthropic", (req) => result(req.model));
    const t = { id: `tenant-${crypto.randomUUID()}`, settings: { aiRequestsPerMinute: 1, allowPlatformAi: true } };
    await AiService.complete(t, ["claude-a"], request);
    const error = await rejection(AiService.complete(t, ["claude-a"], request));
    expect(error.statusCode).toBe(429);
    expect(adapterCalls).toHaveLength(1);
  });

  it("adds the call's tokens to the tenant's daily budget", async () => {
    stubAdapter("anthropic", (req) => result(req.model));
    const t = { id: `tenant-${crypto.randomUUID()}`, settings: { allowPlatformAi: true, aiTokensPerDay: 1000 } };
    await AiService.complete(t, ["claude-a"], request);
    expect((await TenantQuota.aiTokenWindow(t)).used).toBe(15);
  });

  it("uses a tenant provider with its decrypted key, base URL and pricing", async () => {
    const tenantId = `tenant-${crypto.randomUUID()}`;
    const provider = row(tenantId, {
      config: { baseUrl: "https://llm.example.com", pricing: { "*": { inputPerMTok: 3, outputPerMTok: 15 } } },
    });
    AiProviderRepository.listEnabled = async () => [provider];
    useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
    stubAdapter("anthropic", (req) => result(req.model));

    const outcome = await AiService.complete(tenantRef(tenantId), ["claude-a"], request);
    expect(adapterCalls[0]).toMatchObject({ apiKey: "sk-tenant", baseUrl: "https://llm.example.com" });
    expect(outcome.route).toMatchObject({ source: "tenant", name: "main" });
    // 10 in * 3 + 5 out * 15 micro-USD.
    expect(metered[0]).toMatchObject({ provider: "tenant:main", costMicros: 105 });
  });

  it("refuses a tenant provider whose base URL resolves to a private address", async () => {
    const tenantId = `tenant-${crypto.randomUUID()}`;
    AiProviderRepository.listEnabled = async () => [row(tenantId, { config: { baseUrl: "https://llm.example.com" } })];
    useOutboundResolverForTests(async () => [{ address: "10.0.0.7" }]);
    stubAdapter("anthropic", (req) => result(req.model));

    const error = await rejection(AiService.complete(tenantRef(tenantId), ["claude-a"], request));
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("private address");
    expect(adapterCalls).toEqual([]);
  });

  it("lets the default tenant use in-cluster provider endpoints", async () => {
    AiProviderRepository.listEnabled = async () => [row(DEFAULT_TENANT_ID, { config: { baseUrl: "http://10.0.0.7:8000" } })];
    useOutboundResolverForTests(async () => {
      throw new Error("must not resolve");
    });
    stubAdapter("anthropic", (req) => result(req.model));

    const outcome = await AiService.complete(tenantRef(), ["claude-a"], request);
    expect(outcome.route.source).toBe("tenant");
    expect(adapterCalls[0]!.baseUrl).toBe("http://10.0.0.7:8000");
  });
});

describe("toChatResponse", () => {
  const route = {
    source: "platform" as const,
    provider: "anthropic" as const,
    name: "anthropic",
    model: "claude-a",
    connection: { apiKey: "k", baseUrl: "https://x", timeoutMs: 1000 },
  };

  it("parses JSON text, including fenced JSON, only when asked", () => {
    const outcome = { result: result("claude-a", '```json\n{"a":1}\n```'), route, latencyMs: 5, attempts: [] };
    expect(toChatResponse(outcome, true).json).toEqual({ a: 1 });
    expect(toChatResponse(outcome, false)).not.toHaveProperty("json");
    expect(toChatResponse({ ...outcome, result: result("claude-a", "not json") }, true).json).toBeNull();
  });

  it("totals tokens and prices only when pricing is known", () => {
    const outcome = { result: result("claude-a"), route, latencyMs: 5, attempts: [] };
    expect(toChatResponse(outcome, undefined)).toMatchObject({
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      costUsd: null,
      provider: "anthropic",
      providerName: "anthropic",
      source: "platform",
    });
    const priced = { ...outcome, route: { ...route, pricing: { inputPerMTok: 1_000_000, outputPerMTok: 0 } } };
    expect(toChatResponse(priced, undefined).costUsd).toBe(10);
  });
});

// ---------------------------------------------------------------- provider admin

function ctx(role: TenantRole, tenantId = `tenant-${crypto.randomUUID()}`, settings: TenantSettings = {}): AuthContext {
  return {
    user: { id: "user-1", email: "a@acme.test", role: "user" },
    method: "session",
    provider: "better-auth",
    scopes: ["user"],
    tenant: { id: tenantId, slug: "acme", name: "Acme", role, settings },
  };
}

const createBody = (overrides: Record<string, unknown> = {}) =>
  ({
    name: "main",
    type: "anthropic",
    priority: 0,
    enabled: true,
    config: {},
    secret: "sk-tenant-secret",
    ...overrides,
  }) as Parameters<typeof AiService.createProvider>[1];

describe("AI provider admin", () => {
  it("needs a tenant admin for every operation", async () => {
    const member = ctx("member");
    await expect(AiService.listProviders(member)).rejects.toMatchObject({ statusCode: 403 });
    await expect(AiService.createProvider(member, createBody())).rejects.toMatchObject({ statusCode: 403 });
    await expect(AiService.updateProvider(member, "p1", { enabled: false })).rejects.toMatchObject({ statusCode: 403 });
    await expect(AiService.removeProvider(member, "p1")).rejects.toMatchObject({ statusCode: 403 });
  });

  it("creates a provider with an encrypted, tenant-bound secret and audits it", async () => {
    const auth = ctx("admin");
    const tenantId = auth.tenant!.id;
    let stored: DbTenantAiProvider | undefined;
    AiProviderRepository.create = async (input) => {
      stored = { ...input, createdAt: new Date(), updatedAt: new Date() } as DbTenantAiProvider;
      return stored;
    };

    const response = await AiService.createProvider(auth, createBody());
    expect(response).toMatchObject({ name: "main", type: "anthropic", hasSecret: true });
    expect(JSON.stringify(response)).not.toContain("sk-tenant-secret");
    expect(stored!.secretCiphertext).not.toContain("sk-tenant-secret");
    const box = getSecretBox(SECRET_KEY)!;
    expect(box.decrypt(stored!.secretCiphertext, aiProviderSecretAad(tenantId, stored!.id))).toBe("sk-tenant-secret");
    expect(() => box.decrypt(stored!.secretCiphertext, aiProviderSecretAad("other-tenant", stored!.id))).toThrow();
    expect(audits).toEqual([{ message: "tenant.ai_provider_added", metadata: { providerId: stored!.id, type: "anthropic" } }]);
  });

  it("rejects a private base URL for tenants but not for the default tenant", async () => {
    useOutboundResolverForTests(async () => [{ address: "192.168.1.10" }]);
    AiProviderRepository.create = async (input) => ({ ...input, createdAt: new Date(), updatedAt: new Date() }) as DbTenantAiProvider;

    const error = await rejection(
      AiService.createProvider(ctx("owner"), createBody({ config: { baseUrl: "https://llm.internal-corp.example" } })),
    );
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("private address");

    const ok = await AiService.createProvider(ctx("owner", DEFAULT_TENANT_ID), createBody({ config: { baseUrl: "http://ollama:11434/v1" } }));
    expect(ok.config.baseUrl).toBe("http://ollama:11434/v1");
  });

  it("answers 409 for a duplicate name, also when the driver wraps the error", async () => {
    AiProviderRepository.create = async () => {
      throw new Error("insert failed", { cause: { code: "23505" } });
    };
    const error = await rejection(AiService.createProvider(ctx("admin"), createBody({ name: "dup" })));
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('An AI provider named "dup" already exists');
  });

  it("passes other database errors through", async () => {
    AiProviderRepository.create = async () => {
      throw Object.assign(new Error("fk violation"), { code: "23503" });
    };
    await expect(AiService.createProvider(ctx("admin"), createBody())).rejects.toThrow("fk violation");
  });

  it("answers 503 when TENANT_SECRET_KEY is not configured", async () => {
    delete process.env.TENANT_SECRET_KEY;
    resetEnvForTests();
    let created = false;
    AiProviderRepository.create = async (input) => {
      created = true;
      return input as DbTenantAiProvider;
    };
    const error = await rejection(AiService.createProvider(ctx("admin"), createBody()));
    expect(error.statusCode).toBe(503);
    expect(created).toBe(false);
  });

  it("updates only the given fields, re-encrypts a new secret and audits field names", async () => {
    const auth = ctx("admin");
    const tenantId = auth.tenant!.id;
    const existing = row(tenantId, { id: "p1" });
    let patch: Record<string, unknown> | undefined;
    AiProviderRepository.find = async () => existing;
    AiProviderRepository.update = async (_tenant, _id, next) => {
      patch = next;
      return { ...existing, ...next };
    };

    await AiService.updateProvider(auth, "p1", { enabled: false, secret: "sk-new" });
    expect(Object.keys(patch!).sort()).toEqual(["enabled", "secretCiphertext"]);
    expect(getSecretBox(SECRET_KEY)!.decrypt(String(patch!.secretCiphertext), aiProviderSecretAad(tenantId, "p1"))).toBe("sk-new");
    expect(audits[0]).toEqual({ message: "tenant.ai_provider_updated", metadata: { providerId: "p1", fields: ["enabled", "secret"] } });
    expect(JSON.stringify(audits)).not.toContain("sk-new");
  });

  it("answers 404 for unknown providers", async () => {
    AiProviderRepository.find = async () => null;
    await expect(AiService.updateProvider(ctx("admin"), "nope", { enabled: true })).rejects.toMatchObject({ statusCode: 404 });

    AiProviderRepository.find = async (tenantId) => row(tenantId);
    AiProviderRepository.update = async () => null;
    await expect(AiService.updateProvider(ctx("admin"), "gone", { enabled: true })).rejects.toMatchObject({ statusCode: 404 });

    AiProviderRepository.remove = async () => false;
    await expect(AiService.removeProvider(ctx("admin"), "nope")).rejects.toMatchObject({ statusCode: 404 });
    expect(audits).toEqual([]);
  });

  it("answers 409 when a rename collides", async () => {
    AiProviderRepository.find = async (tenantId) => row(tenantId);
    AiProviderRepository.update = async () => {
      throw Object.assign(new Error("duplicate"), { code: "23505" });
    };
    const error = await rejection(AiService.updateProvider(ctx("admin"), "p1", { name: "taken" }));
    expect(error.statusCode).toBe(409);
    expect(error.message).toContain('"taken"');
  });

  it("removes a provider and audits it", async () => {
    AiProviderRepository.remove = async () => true;
    await AiService.removeProvider(ctx("owner"), "p1");
    expect(audits).toEqual([{ message: "tenant.ai_provider_removed", metadata: { providerId: "p1" } }]);
  });

  it("lists providers without secrets", async () => {
    const auth = ctx("admin");
    AiProviderRepository.list = async (tenantId) => [row(tenantId, { id: "p1" })];
    const list = await AiService.listProviders(auth);
    expect(list).toEqual([
      {
        id: "p1",
        name: "main",
        type: "anthropic",
        priority: 0,
        enabled: true,
        config: {},
        hasSecret: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
    expect(toProviderResponse(row("t", { secretCiphertext: "" })).hasSecret).toBe(false);
  });
});

describe("AiService.models", () => {
  it("lists enabled tenant providers, then platform providers when allowed", async () => {
    AiProviderRepository.list = async (tenantId) => [
      row(tenantId, { name: "main", config: { models: ["claude-a"], defaultModel: "claude-a" } }),
      row(tenantId, { name: "off", enabled: false }),
    ];
    const allowed = await AiService.models(ctx("member", `tenant-${crypto.randomUUID()}`, { allowPlatformAi: true }));
    expect(allowed.defaultModel).toBeNull();
    expect(allowed.providers.map((provider) => [provider.source, provider.name])).toEqual([
      ["tenant", "main"],
      ["platform", "anthropic"],
      ["platform", "openai"],
    ]);
    expect(allowed.providers[0]).toMatchObject({ models: ["claude-a"], defaultModel: "claude-a" });

    const isolated = await AiService.models(ctx("member"));
    expect(isolated.providers.map((provider) => provider.source)).toEqual(["tenant"]);
  });

  it("needs a tenant", async () => {
    await expect(AiService.models({ ...ctx("member"), tenant: null })).rejects.toMatchObject({ statusCode: 403 });
  });
});
