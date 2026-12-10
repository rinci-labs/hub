import { afterEach, describe, expect, it } from "bun:test";

import { TelegramTaskProcessor, WebhookTaskProcessor } from "../src/infra/task-processor";
import type { TelegramTaskJob, WebhookTaskJob } from "../src/modules/tasks/schema";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("WebhookTaskProcessor", () => {
  it("posts the task example to the configured webhook URL", async () => {
    const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      requests.push({
        input: input instanceof Request ? input.clone() : input,
        init,
      });
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const job: WebhookTaskJob = {
      kind: "webhook",
      name: "code.clean",
      webhook: { url: "https://example.com/hooks/hub" },
      payload: { repo: "rinci/hub" },
      requestId: "req-1",
      userId: "user-1",
      apiKeyId: "key-1",
    };

    await new WebhookTaskProcessor(job, "job-1").process();

    expect(requests).toHaveLength(1);
    const request = requests[0]?.input;
    expect(request).toBeInstanceOf(Request);
    const sentRequest = request as Request;
    expect(sentRequest.url).toBe("https://example.com/hooks/hub");
    expect(sentRequest.method).toBe("POST");
    expect(sentRequest.headers.get("content-type")).toBe("application/json");
    expect(sentRequest.headers.get("x-hub-task-kind")).toBe("webhook");
    expect(sentRequest.headers.get("x-hub-task-name")).toBe("code.clean");
    expect(sentRequest.headers.get("x-hub-task-id")).toBe("job-1");
    expect(sentRequest.headers.get("x-request-id")).toBe("req-1");
    expect(await sentRequest.json()).toEqual({
      name: "code.clean",
      payload: { repo: "rinci/hub" },
      requestId: "req-1",
      tenantId: null,
      userId: "user-1",
      apiKeyId: "key-1",
    });
  });

  it("fails the task when the webhook responds with an error status", async () => {
    globalThis.fetch = (async () => {
      return new Response("nope", { status: 500 });
    }) as typeof fetch;

    await expect(
      new WebhookTaskProcessor({
        kind: "webhook",
        name: "code.optimize",
        webhook: { url: "https://example.com/hooks/hub" },
      }).process(),
    ).rejects.toThrow("Webhook action failed with status 500");
  });
});

describe("TelegramTaskProcessor", () => {
  it("sends the direct Telegram task to the user-provided API URL", async () => {
    const requests: Array<RequestInfo | URL> = [];
    globalThis.fetch = (async (input) => {
      requests.push(input instanceof Request ? input.clone() : input);
      return Response.json({ ok: true, result: { message_id: 1 } });
    }) as typeof fetch;

    const job: TelegramTaskJob = {
      kind: "telegram",
      name: "notifications.telegram.reminder",
      payload: {
        url: "https://api.telegram.org/bottest-token/sendMessage",
        body: {
          chat_id: "-5218051725",
          text: "Event reminder",
          disable_notification: true,
        },
      },
      requestId: "req-1",
      userId: "user-1",
      apiKeyId: "key-1",
    };

    await new TelegramTaskProcessor(job, "job-1").process();

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request).toBeInstanceOf(Request);
    const sentRequest = request as Request;
    expect(sentRequest.url).toBe(
      "https://api.telegram.org/bottest-token/sendMessage",
    );
    expect(sentRequest.method).toBe("POST");
    expect(await sentRequest.json()).toEqual({
      chat_id: "-5218051725",
      text: "Event reminder",
      disable_notification: true,
    });
  });
});
