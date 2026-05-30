import { describe, expect, it } from "bun:test";

import { TaskService } from "../src/modules/tasks/service";
import type { AuthContext } from "../src/modules/auth/types";
import type { TaskModel, TaskQueueJob } from "../src/modules/tasks/schema";

type EnqueueCall = {
  name: string;
  payload: TaskQueueJob;
  opts?: {
    jobId?: string;
    schedule?: {
      cron?: string;
      everyMinutes?: number;
      timezone?: string;
      startAt?: string;
      endAt?: string;
      eventEndsAt?: string;
      endBeforeSeconds?: number;
      limit?: number;
      runImmediately?: boolean;
      key?: string;
    };
    logContext?: Record<string, unknown>;
  };
};

class FakePublisher {
  calls: EnqueueCall[] = [];

  async enqueue(
    name: string,
    payload: TaskQueueJob,
    opts?: EnqueueCall["opts"],
  ): Promise<void> {
    this.calls.push({ name, payload, opts });
  }
}

const auth: AuthContext = {
  user: {
    id: "user-1",
    email: "team@rin.ci",
    role: "user",
  },
  method: "api_key",
  provider: "internal",
  apiKeyId: "key-1",
  scopes: ["tasks:enqueue"],
};

const digestNotificationTaskExample = {
  kind: "webhook",
  name: "notifications.send",
  webhook: { url: "https://example.com/hooks/hub" },
  payload: { channel: "email", template: "digest" },
  schedule: {
    cron: "*/15 * * * *",
    timezone: "Asia/Jakarta",
    startAt: "2026-06-01T00:00:00.000Z",
    endAt: "2026-06-30T00:00:00.000Z",
    limit: 20,
    runImmediately: true,
    key: "daily-digest",
  },
} satisfies TaskModel["webhookTaskBody"];

const telegramReminderTaskExample = {
  kind: "telegram",
  name: "notifications.telegram.reminder",
  payload: {
    url: "https://api.telegram.org/bottest-token/sendMessage",
    body: {
      chat_id: "-5218051725",
      text: "Event reminder",
      disable_notification: true,
    },
    metadata: {
      eventId: "event-1",
    },
  },
  schedule: {
    everyMinutes: 1,
    eventEndsAt: "2026-06-01T12:00:00.000Z",
    endBeforeSeconds: 3600,
    timezone: "Asia/Jakarta",
    key: "event-1-telegram-reminders",
  },
} satisfies TaskModel["telegramTaskBody"];

describe("TaskService", () => {
  it("queues notification webhook tasks with cron criteria", async () => {
    const publisher = new FakePublisher();
    const service = new TaskService(publisher);

    await service.enqueueWebhookTask(
      digestNotificationTaskExample,
      { auth, requestId: "req-1" },
    );

    expect(publisher.calls).toHaveLength(1);
    expect(publisher.calls[0]).toMatchObject({
      name: "webhook",
      payload: {
        kind: "webhook",
        name: "notifications.send",
        webhook: { url: "https://example.com/hooks/hub" },
        payload: { channel: "email", template: "digest" },
        requestId: "req-1",
        userId: "user-1",
        apiKeyId: "key-1",
      },
      opts: {
        jobId: "cron:daily-digest",
        schedule: {
          cron: "*/15 * * * *",
          timezone: "Asia/Jakarta",
          startAt: "2026-06-01T00:00:00.000Z",
          endAt: "2026-06-30T00:00:00.000Z",
          limit: 20,
          runImmediately: true,
          key: "daily-digest",
        },
        logContext: {
          taskName: "notifications.send",
          requestId: "req-1",
          userId: "user-1",
        },
      },
    });
  });

  it("normalizes Telegram reminder schedules from event end criteria", async () => {
    const publisher = new FakePublisher();
    const service = new TaskService(publisher);

    await service.enqueueTelegramTask(
      telegramReminderTaskExample,
      { auth, requestId: "req-1" },
    );

    expect(publisher.calls[0]).toMatchObject({
      name: "telegram",
      payload: {
        kind: "telegram",
        name: "notifications.telegram.reminder",
        payload: {
          url: "https://api.telegram.org/bottest-token/sendMessage",
          body: {
            chat_id: "-5218051725",
            text: "Event reminder",
            disable_notification: true,
          },
          metadata: {
            eventId: "event-1",
          },
        },
      },
      opts: {
        jobId: "cron:event-1-telegram-reminders",
        schedule: {
          cron: "* * * * *",
          everyMinutes: 1,
          eventEndsAt: "2026-06-01T12:00:00.000Z",
          endBeforeSeconds: 3600,
          endAt: "2026-06-01T11:00:00.000Z",
          timezone: "Asia/Jakarta",
          key: "event-1-telegram-reminders",
        },
      },
    });
  });
});
