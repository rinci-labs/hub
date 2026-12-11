import type { AiProviderName } from "../../config/env.shared";

export type { AiProviderName };

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Provider-neutral chat request. Adapters translate it to each provider's API. */
export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  system?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  /** Ask the model for a single JSON object. */
  json?: boolean;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatResult {
  text: string;
  model: string;
  finishReason: string | null;
  usage: ChatUsage;
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "done"; result: ChatResult };

/** Credentials and endpoint for one provider account. */
export interface ProviderConnection {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
}

export interface ChatAdapter {
  complete(request: ChatRequest, connection: ProviderConnection, signal?: AbortSignal): Promise<ChatResult>;
  stream(
    request: ChatRequest,
    connection: ProviderConnection,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatStreamEvent>;
}

/**
 * A provider call failed. `retryable` errors (rate limits, 5xx, network) may
 * succeed on another provider or a later attempt; others (bad request, auth)
 * will not.
 */
export class ProviderError extends Error {
  constructor(
    readonly provider: AiProviderName,
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export const DEFAULT_MAX_TOKENS = 1024;
