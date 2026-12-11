import { afterEach, describe, expect, it } from "bun:test";

import { anthropicAdapter, geminiAdapter, openAiAdapter } from "../src/modules/ai/adapters";
import { readSse } from "../src/modules/ai/http";
import type { DbTenantAiProvider } from "../src/modules/ai/repository";
import { buildRoutes, inferProvider, parseModelSpec } from "../src/modules/ai/routing";
import { ProviderError, type ChatStreamEvent, type ProviderConnection } from "../src/modules/ai/types";
import { RateLimiter } from "../src/libs/rate-limit";
import { useRedisClientForTests } from "../src/libs/redis";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useRedisClientForTests(undefined);
});

type Captured = { url: string; init: RequestInit; body: Record<string, unknown>; headers: Record<string, string> };

function stubFetch(respond: (captured: Captured) => Response): Captured[] {
  const calls: Captured[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const captured = {
      url: String(url),
      init: init ?? {},
      body: init?.body ? JSON.parse(String(init.body)) : {},
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(captured);
    return respond(captured);
  }) as typeof fetch;
  return calls;
}

function sse(events: unknown[], { done = false } = {}): Response {
  const text = events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("") +
    (done ? "data: [DONE]\n\n" : "");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

async function collect(stream: AsyncGenerator<ChatStreamEvent>) {
  const deltas: string[] = [];
  let done: Extract<ChatStreamEvent, { type: "done" }>["result"] | undefined;
  for await (const event of stream) {
    if (event.type === "delta") deltas.push(event.text);
    else done = event.result;
  }
  return { deltas, done };
}

const conn = (baseUrl: string): ProviderConnection => ({ apiKey: "sk-test", baseUrl, timeoutMs: 5000 });

function row(partial: Partial<DbTenantAiProvider> & Pick<DbTenantAiProvider, "name" | "type">): DbTenantAiProvider {
  return {
    id: partial.id ?? `id-${partial.name}`,
    tenantId: "tenant-1",
    priority: 0,
    enabled: true,
    config: {},
    secretCiphertext: "ciphertext",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...partial,
  };
}

const routeInput = (overrides: Partial<Parameters<typeof buildRoutes>[0]> = {}) => ({
  tenantId: "tenant-1",
  allowPlatformAi: false,
  rows: [] as DbTenantAiProvider[],
  platform: [] as Array<"anthropic" | "openai" | "gemini">,
  models: [] as string[],
  decrypt: (provider: DbTenantAiProvider) => `key-${provider.name}`,
  platformKey: (provider: string) => `platform-${provider}`,
  baseUrl: (provider: string) => `https://${provider}.default`,
  timeoutMs: 1000,
  ...overrides,
});

describe("model specs and routing", () => {
  it("parses provider prefixes without breaking slash-style model ids", () => {
    expect(parseModelSpec("anthropic/claude-x", [])).toEqual({ providerType: "anthropic", model: "claude-x" });
    expect(parseModelSpec("router/meta-llama/llama-4", ["Router"])).toEqual({
      providerName: "Router",
      model: "meta-llama/llama-4",
    });
    expect(parseModelSpec("meta-llama/llama-4", [])).toEqual({ model: "meta-llama/llama-4" });
    expect(parseModelSpec("gemini", [])).toEqual({ providerType: "gemini", model: "" });
    expect(inferProvider("claude-sonnet-5-5")).toBe("anthropic");
    expect(inferProvider("gpt-5")).toBe("openai");
    expect(inferProvider("gemini-3-pro")).toBe("gemini");
    expect(inferProvider("llama3")).toBeUndefined();
  });

  it("tries tenant providers by priority, then platform providers when allowed", () => {
    const plan = buildRoutes(
      routeInput({
        allowPlatformAi: true,
        platform: ["anthropic", "openai"],
        rows: [row({ name: "acme-claude", type: "anthropic", priority: 0 })],
        models: ["claude-x"],
      }),
    );
    expect(plan.routes.map((route) => `${route.source}:${route.name}:${route.model}`)).toEqual([
      "tenant:acme-claude:claude-x",
      "platform:anthropic:claude-x",
    ]);
    expect(plan.routes[0]?.connection.apiKey).toBe("key-acme-claude");
  });

  it("does not send a model to a vendor that cannot serve it, unless the allowlist says so", () => {
    const rows = [
      row({ name: "oa", type: "openai" }),
      row({ name: "proxy", type: "openai", config: { models: ["claude-x"], baseUrl: "https://proxy.example" } }),
    ];
    const plan = buildRoutes(routeInput({ rows, models: ["claude-x"] }));
    expect(plan.routes.map((route) => route.name)).toEqual(["proxy"]);
    expect(plan.routes[0]?.connection.baseUrl).toBe("https://proxy.example");
  });

  it("follows fallback models in order and uses provider default models", () => {
    const rows = [
      row({ name: "g", type: "gemini", config: { defaultModel: "gemini-flash" } }),
      row({ name: "oa", type: "openai" }),
    ];
    const plan = buildRoutes(routeInput({ rows, models: ["gpt-5", "gemini"] }));
    expect(plan.routes.map((route) => `${route.name}:${route.model}`)).toEqual(["oa:gpt-5", "g:gemini-flash"]);
  });

  it("explains why nothing can serve a request", () => {
    expect(buildRoutes(routeInput({ models: ["gpt-5"] })).emptyReason).toContain("no AI providers");
    expect(buildRoutes(routeInput({ models: [] })).emptyReason).toContain("AI_DEFAULT_MODEL");
    const restricted = [row({ name: "oa", type: "openai", config: { models: ["gpt-5-mini"] } })];
    expect(buildRoutes(routeInput({ rows: restricted, models: ["gpt-5"] })).emptyReason).toContain("gpt-5");
    // Platform providers are ignored unless the tenant may use them.
    expect(buildRoutes(routeInput({ platform: [], models: ["gpt-5"] })).routes).toHaveLength(0);
  });
});

describe("provider adapters", () => {
  it("anthropic: maps messages, system, json and usage", async () => {
    const calls = stubFetch(() =>
      Response.json({
        model: "claude-x-2026",
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"ok":' }, { type: "text", text: "true}" }],
        usage: { input_tokens: 12, output_tokens: 5 },
      }),
    );
    const result = await anthropicAdapter.complete(
      { model: "claude-x", messages: [{ role: "user", content: "hi" }], system: "be brief", json: true, maxTokens: 50 },
      conn("https://api.anthropic.com"),
    );
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0]?.headers["x-api-key"]).toBe("sk-test");
    expect(calls[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(calls[0]?.body.max_tokens).toBe(50);
    expect(String(calls[0]?.body.system)).toContain("JSON");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(result).toEqual({
      text: '{"ok":true}',
      model: "claude-x-2026",
      finishReason: "end_turn",
      usage: { inputTokens: 12, outputTokens: 5 },
    });
  });

  it("anthropic: streams text deltas and final usage", async () => {
    stubFetch(() =>
      sse([
        { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 9, output_tokens: 1 } } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
        { type: "message_stop" },
      ]),
    );
    const { deltas, done } = await collect(
      anthropicAdapter.stream({ model: "claude-x", messages: [{ role: "user", content: "hi" }] }, conn("https://a.test")),
    );
    expect(deltas).toEqual(["Hel", "lo"]);
    expect(done).toMatchObject({ text: "Hello", finishReason: "end_turn", usage: { inputTokens: 9, outputTokens: 4 } });
  });

  it("openai: picks the max-tokens field by host and sets json mode", async () => {
    const calls = stubFetch(() =>
      Response.json({
        model: "gpt-5",
        choices: [{ message: { content: "hey" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    );
    const request = { model: "gpt-5", messages: [{ role: "user" as const, content: "hi" }], json: true, maxTokens: 10 };
    const result = await openAiAdapter.complete(request, conn("https://api.openai.com/v1"));
    await openAiAdapter.complete(request, conn("http://ollama.local:11434/v1/"));
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[0]?.headers.authorization).toBe("Bearer sk-test");
    expect(calls[0]?.body.max_completion_tokens).toBe(10);
    expect(calls[0]?.body.response_format).toEqual({ type: "json_object" });
    expect((calls[0]?.body.messages as Array<{ role: string }> | undefined)?.[0]?.role).toBe("system");
    expect(calls[1]?.url).toBe("http://ollama.local:11434/v1/chat/completions");
    expect(calls[1]?.body.max_tokens).toBe(10);
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 2 });
  });

  it("openai: streams with usage from the final chunk", async () => {
    const calls = stubFetch(() =>
      sse(
        [
          { model: "gpt-5", choices: [{ delta: { content: "a" } }] },
          { model: "gpt-5", choices: [{ delta: { content: "b" }, finish_reason: "stop" }] },
          { model: "gpt-5", choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
        ],
        { done: true },
      ),
    );
    const { deltas, done } = await collect(
      openAiAdapter.stream({ model: "gpt-5", messages: [{ role: "user", content: "hi" }] }, conn("https://x.test/v1")),
    );
    expect(calls[0]?.body.stream_options).toEqual({ include_usage: true });
    expect(deltas).toEqual(["a", "b"]);
    expect(done).toMatchObject({ text: "ab", finishReason: "stop", usage: { inputTokens: 7, outputTokens: 2 } });
  });

  it("gemini: maps roles, system instruction and thought tokens", async () => {
    const calls = stubFetch(() =>
      Response.json({
        modelVersion: "gemini-3-pro",
        candidates: [
          { content: { parts: [{ text: "thinking", thought: true }, { text: "answer" }] }, finishReason: "STOP" },
        ],
        usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 3, thoughtsTokenCount: 10 },
      }),
    );
    const result = await geminiAdapter.complete(
      {
        model: "models/gemini-3-pro",
        system: "sys",
        json: true,
        messages: [
          { role: "user", content: "q" },
          { role: "assistant", content: "a" },
          { role: "user", content: "q2" },
        ],
      },
      conn("https://generativelanguage.googleapis.com/v1beta"),
    );
    expect(calls[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro:generateContent",
    );
    expect(calls[0]?.headers["x-goog-api-key"]).toBe("sk-test");
    expect((calls[0]?.body.contents as Array<{ role: string }> | undefined)?.map((item) => item.role)).toEqual(["user", "model", "user"]);
    expect(calls[0]?.body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect((calls[0]?.body.generationConfig as Record<string, unknown> | undefined)?.responseMimeType).toBe("application/json");
    expect(result).toMatchObject({ text: "answer", finishReason: "STOP", usage: { inputTokens: 4, outputTokens: 13 } });
  });

  it("gemini: streams over SSE", async () => {
    const calls = stubFetch(() =>
      sse([
        { candidates: [{ content: { parts: [{ text: "x" }] } }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } },
        { candidates: [{ content: { parts: [{ text: "y" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 2 } },
      ]),
    );
    const { deltas, done } = await collect(
      geminiAdapter.stream({ model: "gemini-3", messages: [{ role: "user", content: "hi" }] }, conn("https://g.test/v1beta")),
    );
    expect(calls[0]?.url).toBe("https://g.test/v1beta/models/gemini-3:streamGenerateContent?alt=sse");
    expect(deltas).toEqual(["x", "y"]);
    expect(done).toMatchObject({ text: "xy", finishReason: "STOP", usage: { inputTokens: 2, outputTokens: 2 } });
  });

  it("classifies provider errors for fallback", async () => {
    const statuses = [429, 400, 503, 302];
    let index = 0;
    stubFetch(() => {
      const status = statuses[index++] ?? 500;
      return status === 302
        ? new Response(null, { status, headers: { location: "https://evil.test" } })
        : Response.json({ error: { message: `boom ${status}` } }, { status });
    });
    const call = () =>
      openAiAdapter.complete({ model: "m", messages: [{ role: "user", content: "x" }] }, conn("https://x.test")).catch((e) => e);
    const [rateLimited, badRequest, outage, redirect] = [await call(), await call(), await call(), await call()];
    expect(rateLimited).toBeInstanceOf(ProviderError);
    expect(rateLimited.retryable).toBe(true);
    expect(rateLimited.message).toContain("boom 429");
    expect(badRequest.retryable).toBe(false);
    expect(outage.retryable).toBe(true);
    expect(redirect.message).toContain("redirect");
    expect(redirect.retryable).toBe(false);
  });

  it("reads SSE events split across chunks", async () => {
    const encoder = new TextEncoder();
    const parts = ["data: {\"a\":", "1}\n", "\ndata: two\r\n\r\n: comment\n\nevent: x\ndata: three"];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    });
    const events: string[] = [];
    for await (const data of readSse(body)) events.push(data);
    expect(events).toEqual(['{"a":1}', "two", "three"]);
  });
});

describe("rate limiter budgets", () => {
  it("counts amounts and peeks without counting (memory fallback)", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `test-${crypto.randomUUID()}`, limit: 100, windowMs: 60_000 });
    expect((await limiter.peek("t")).count).toBe(0);
    await limiter.incrementBy("t", 60);
    expect((await limiter.peek("t")).exceeded).toBe(false);
    const over = await limiter.incrementBy("t", 41);
    expect(over.count).toBe(101);
    expect(over.exceeded).toBe(true);
    const peek = await limiter.peek("t");
    expect(peek.count).toBe(101);
    expect(peek.exceeded).toBe(true);
    expect((await limiter.peek("t", 1000)).exceeded).toBe(false);
  });
});
