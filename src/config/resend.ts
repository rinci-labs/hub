export interface ResendConfig {
  apiKey: string;
  endpoint: string;
}

export interface ResendSendOptions {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  idempotencyKey?: string;
}

interface ResendResponseBody {
  id?: unknown;
  name?: unknown;
  message?: unknown;
}

export class ResendTransport {
  constructor(private readonly config: ResendConfig) {}

  async send(options: ResendSendOptions): Promise<{ messageId: string }> {
    const headers = new Headers({
      authorization: `Bearer ${this.config.apiKey}`,
      "content-type": "application/json",
    });

    if (options.idempotencyKey) {
      headers.set("Idempotency-Key", options.idempotencyKey);
    }

    const response = await fetch(this.config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: options.from,
        to: [options.to],
        subject: options.subject,
        text: options.text,
        ...(options.html ? { html: options.html } : {}),
      }),
    });

    const body = await this.parseBody(response);

    if (!response.ok) {
      const detail = typeof body?.message === "string" ? body.message : response.statusText;
      throw new Error(`Resend send failed (${response.status}): ${detail}`);
    }

    if (typeof body?.id !== "string") {
      throw new Error("Resend send failed: missing message id");
    }

    return { messageId: body.id };
  }

  private async parseBody(response: Response): Promise<ResendResponseBody | undefined> {
    try {
      return (await response.json()) as ResendResponseBody;
    } catch {
      return undefined;
    }
  }
}
