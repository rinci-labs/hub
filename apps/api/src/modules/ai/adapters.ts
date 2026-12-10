import { joinUrl, parseJson, providerFetch, readSse } from "./http";
import {
  DEFAULT_MAX_TOKENS,
  ProviderError,
  type AiProviderName,
  type ChatAdapter,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
  type ProviderConnection,
} from "./types";

const JSON_INSTRUCTION = "Respond with a single valid JSON object and nothing else.";

function systemWithJson(request: ChatRequest): string | undefined {
  if (!request.json) return request.system;
  return request.system ? `${request.system}\n\n${JSON_INSTRUCTION}` : JSON_INSTRUCTION;
}

// ---------------------------------------------------------------- Anthropic

type AnthropicResponse = {
  model?: string;
  stop_reason?: string | null;
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
};

type AnthropicEvent = {
  type: string;
  message?: AnthropicResponse;
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
};

function anthropicBody(request: ChatRequest, stream: boolean) {
  const system = systemWithJson(request);
  return {
    model: request.model,
    max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
    ...(system ? { system } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stop?.length ? { stop_sequences: request.stop } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

function anthropicHeaders(connection: ProviderConnection): Record<string, string> {
  return { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01" };
}

export const anthropicAdapter: ChatAdapter = {
  async complete(request, connection, signal) {
    const response = await providerFetch(
      "anthropic",
      joinUrl(connection.baseUrl, "v1/messages"),
      { headers: anthropicHeaders(connection), body: anthropicBody(request, false) },
      connection,
      signal,
    );
    const data = (await response.json()) as AnthropicResponse;
    return {
      text: (data.content ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join(""),
      model: data.model ?? request.model,
      finishReason: data.stop_reason ?? null,
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    };
  },

  async *stream(request, connection, signal) {
    const response = await providerFetch(
      "anthropic",
      joinUrl(connection.baseUrl, "v1/messages"),
      { headers: anthropicHeaders(connection), body: anthropicBody(request, true) },
      connection,
      signal,
    );
    const result: ChatResult = {
      text: "",
      model: request.model,
      finishReason: null,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
    for await (const data of readSse(response.body)) {
      const event = parseJson<AnthropicEvent>("anthropic", data);
      switch (event.type) {
        case "message_start":
          result.model = event.message?.model ?? result.model;
          result.usage.inputTokens = event.message?.usage?.input_tokens ?? 0;
          result.usage.outputTokens = event.message?.usage?.output_tokens ?? 0;
          break;
        case "content_block_delta":
          if (event.delta?.type === "text_delta" && event.delta.text) {
            result.text += event.delta.text;
            yield { type: "delta", text: event.delta.text };
          }
          break;
        case "message_delta":
          result.finishReason = event.delta?.stop_reason ?? result.finishReason;
          if (event.usage?.output_tokens !== undefined) result.usage.outputTokens = event.usage.output_tokens;
          if (event.usage?.input_tokens !== undefined) result.usage.inputTokens = event.usage.input_tokens;
          break;
        case "error":
          throw new ProviderError("anthropic", event.error?.message ?? "anthropic stream error", null, true);
      }
    }
    yield { type: "done", result };
  },
};

// ------------------------------------------------------- OpenAI-compatible

type OpenAiResponse = {
  model?: string;
  choices?: Array<{
    message?: { content?: string | null };
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
};

function isOpenAiHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === "api.openai.com";
  } catch {
    return false;
  }
}

function openAiBody(request: ChatRequest, connection: ProviderConnection, stream: boolean) {
  const system = request.system;
  const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;
  return {
    model: request.model,
    messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      ...request.messages.map((message) => ({ role: message.role, content: message.content })),
    ],
    // OpenAI's own API wants max_completion_tokens; compatible servers still read max_tokens.
    ...(isOpenAiHost(connection.baseUrl) ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stop?.length ? { stop: request.stop } : {}),
    ...(request.json ? { response_format: { type: "json_object" } } : {}),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
}

function openAiHeaders(connection: ProviderConnection): Record<string, string> {
  return { authorization: `Bearer ${connection.apiKey}` };
}

export const openAiAdapter: ChatAdapter = {
  async complete(request, connection, signal) {
    // OpenAI's json_object mode requires the word "JSON" in the prompt.
    const prepared = request.json ? { ...request, system: systemWithJson(request) } : request;
    const response = await providerFetch(
      "openai",
      joinUrl(connection.baseUrl, "chat/completions"),
      { headers: openAiHeaders(connection), body: openAiBody(prepared, connection, false) },
      connection,
      signal,
    );
    const data = (await response.json()) as OpenAiResponse;
    const choice = data.choices?.[0];
    return {
      text: choice?.message?.content ?? "",
      model: data.model ?? request.model,
      finishReason: choice?.finish_reason ?? null,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  },

  async *stream(request, connection, signal) {
    const prepared = request.json ? { ...request, system: systemWithJson(request) } : request;
    const response = await providerFetch(
      "openai",
      joinUrl(connection.baseUrl, "chat/completions"),
      { headers: openAiHeaders(connection), body: openAiBody(prepared, connection, true) },
      connection,
      signal,
    );
    const result: ChatResult = {
      text: "",
      model: request.model,
      finishReason: null,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
    for await (const data of readSse(response.body)) {
      if (data.trim() === "[DONE]") break;
      const chunk = parseJson<OpenAiResponse>("openai", data);
      if (chunk.error?.message) throw new ProviderError("openai", chunk.error.message, null, true);
      result.model = chunk.model ?? result.model;
      const choice = chunk.choices?.[0];
      const text = choice?.delta?.content;
      if (text) {
        result.text += text;
        yield { type: "delta", text };
      }
      if (choice?.finish_reason) result.finishReason = choice.finish_reason;
      if (chunk.usage) {
        result.usage = {
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
        };
      }
    }
    yield { type: "done", result };
  },
};

// ------------------------------------------------------------------ Gemini

type GeminiResponse = {
  modelVersion?: string;
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  error?: { message?: string };
};

function geminiModelPath(model: string, method: string): string {
  const name = model.replace(/^models\//, "");
  return `models/${encodeURIComponent(name)}:${method}`;
}

function geminiBody(request: ChatRequest) {
  return {
    contents: request.messages.map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    })),
    ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
    generationConfig: {
      maxOutputTokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.topP !== undefined ? { topP: request.topP } : {}),
      ...(request.stop?.length ? { stopSequences: request.stop } : {}),
      ...(request.json ? { responseMimeType: "application/json" } : {}),
    },
  };
}

function geminiText(data: GeminiResponse): string {
  return (data.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");
}

function geminiUsage(data: GeminiResponse) {
  return {
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens:
      (data.usageMetadata?.candidatesTokenCount ?? 0) + (data.usageMetadata?.thoughtsTokenCount ?? 0),
  };
}

function geminiHeaders(connection: ProviderConnection): Record<string, string> {
  return { "x-goog-api-key": connection.apiKey };
}

export const geminiAdapter: ChatAdapter = {
  async complete(request, connection, signal) {
    const response = await providerFetch(
      "gemini",
      joinUrl(connection.baseUrl, geminiModelPath(request.model, "generateContent")),
      { headers: geminiHeaders(connection), body: geminiBody(request) },
      connection,
      signal,
    );
    const data = (await response.json()) as GeminiResponse;
    return {
      text: geminiText(data),
      model: data.modelVersion ?? request.model,
      finishReason: data.candidates?.[0]?.finishReason ?? null,
      usage: geminiUsage(data),
    };
  },

  async *stream(request, connection, signal) {
    const response = await providerFetch(
      "gemini",
      `${joinUrl(connection.baseUrl, geminiModelPath(request.model, "streamGenerateContent"))}?alt=sse`,
      { headers: geminiHeaders(connection), body: geminiBody(request) },
      connection,
      signal,
    );
    const result: ChatResult = {
      text: "",
      model: request.model,
      finishReason: null,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
    for await (const data of readSse(response.body)) {
      const chunk = parseJson<GeminiResponse>("gemini", data);
      if (chunk.error?.message) throw new ProviderError("gemini", chunk.error.message, null, true);
      const text = geminiText(chunk);
      if (text) {
        result.text += text;
        yield { type: "delta", text };
      }
      result.model = chunk.modelVersion ?? result.model;
      result.finishReason = chunk.candidates?.[0]?.finishReason ?? result.finishReason;
      // Gemini repeats cumulative usage on each chunk; keep the latest.
      if (chunk.usageMetadata) result.usage = geminiUsage(chunk);
    }
    yield { type: "done", result } satisfies ChatStreamEvent;
  },
};

export const ADAPTERS: Record<AiProviderName, ChatAdapter> = {
  anthropic: anthropicAdapter,
  openai: openAiAdapter,
  gemini: geminiAdapter,
};
