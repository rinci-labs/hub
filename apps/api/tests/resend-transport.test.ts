import { afterEach, describe, expect, it } from "bun:test";

import { ResendTransport } from "../src/config/resend";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("ResendTransport", () => {
  it("sends email through the Resend HTTP API", async () => {
    let request: Request | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      request = new Request(input, init);
      return Response.json({ id: "email_123" });
    }) as typeof fetch;

    const transport = new ResendTransport({
      apiKey: "re_test",
      endpoint: "https://api.resend.com/emails",
    });

    const result = await transport.send({
      from: "Hub <noreply@example.com>",
      to: "team@example.com",
      subject: "Hello",
      text: "World",
      html: "<p>World</p>",
      idempotencyKey: "hub-email/job-1",
    });

    expect(result.messageId).toBe("email_123");
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("https://api.resend.com/emails");
    expect(request?.headers.get("authorization")).toBe("Bearer re_test");
    expect(request?.headers.get("content-type")).toBe("application/json");
    expect(request?.headers.get("idempotency-key")).toBe("hub-email/job-1");
    expect(await request?.json()).toEqual({
      from: "Hub <noreply@example.com>",
      to: ["team@example.com"],
      subject: "Hello",
      text: "World",
      html: "<p>World</p>",
    });
  });
});
