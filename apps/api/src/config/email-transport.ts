/**
 * A send through an HTTPS email API failed. `retryable` says whether the
 * same request can succeed later (rate limit, server error, network error)
 * or will fail the same way every time (bad credentials, unverified sender).
 */
export class EmailTransportError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EmailTransportError";
  }
}

/** 429 and 5xx can succeed on a later attempt; other statuses cannot. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Wraps a network error from fetch. Its message names no credentials. */
export function networkError(provider: string, error: unknown): EmailTransportError {
  const detail = error instanceof Error ? error.message : String(error);
  return new EmailTransportError(`${provider} request failed: ${detail}`, true);
}

/** Returns the bare address of "Name <address>" or of a plain address. */
export function bareAddress(value: string): string {
  const match = value.match(/<([^<>]+)>\s*$/);
  return (match?.[1] ?? value).trim();
}

export async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const body = (await response.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
