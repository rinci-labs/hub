import { ProviderError, type AiProviderName, type ProviderConnection } from "./types";

/** Largest error body kept in an error message. */
const ERROR_BODY_LIMIT = 500;

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** Combine the caller's signal with the provider timeout. */
function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Pull a readable message out of a provider error body without echoing secrets. */
function errorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error.message === "string") return parsed.error.message;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // not JSON
  }
  return body.slice(0, ERROR_BODY_LIMIT);
}

/**
 * POST JSON to a provider. Redirects are refused so a provider URL can't
 * bounce the request (and its API key) somewhere else.
 */
export async function providerFetch(
  provider: AiProviderName,
  url: string,
  init: { headers: Record<string, string>; body: unknown },
  connection: ProviderConnection,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...init.headers },
      body: JSON.stringify(init.body),
      redirect: "manual",
      signal: withTimeout(signal, connection.timeoutMs),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new ProviderError(provider, `${provider} request failed: ${reason}`, null, true);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ProviderError(provider, `${provider} answered with a redirect (${response.status})`, response.status, false);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new ProviderError(
      provider,
      `${provider} error ${response.status}: ${errorMessage(body)}`,
      response.status,
      isRetryableStatus(response.status),
    );
  }
  return response;
}

/**
 * Parse a text/event-stream body into `data:` payloads (one per event).
 * Comments, `event:` lines and blank keep-alives are skipped.
 */
export async function* readSse(body: ReadableStream<Uint8Array> | null): AsyncGenerator<string> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, "");
        const data = rawEvent
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield data;
      }
    }
    const tail = buffer
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

export function parseJson<T>(provider: AiProviderName, data: string): T {
  try {
    return JSON.parse(data) as T;
  } catch {
    throw new ProviderError(provider, `${provider} sent malformed JSON`, null, true);
  }
}
