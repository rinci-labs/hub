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
      delaySeconds?: number;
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
      offsetsBeforeEnd?: number[];
      dailyIntervalSeconds?: number;
      reminderCreatedAt?: string;
      reminderCursor?: string;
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
  tenant: { id: "tenant-1", slug: "acme", name: "Acme", role: "member", settings: {} },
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
        jobId: "cron:tenant-1:daily-digest",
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
        jobId: "cron:tenant-1:event-1-telegram-reminders",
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

const eventReminderTaskExample = {
  kind: "telegram",
  name: "notifications.telegram.reminder",
  payload: {
    url: "https://api.telegram.org/bottest-token/sendMessage",
    body: { chat_id: "-5218051725", text: "Event reminder" },
    metadata: { eventId: "event-1" },
  },
  schedule: {
    eventEndsAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    offsetsBeforeEnd: [43200, 21600, 10800, 3600, 1800, 0],
    dailyIntervalSeconds: 86400,
    runImmediately: true,
    key: "event-1-telegram-reminders",
  },
} satisfies TaskModel["telegramTaskBody"];

describe("TaskService event-reminder mode", () => {
  it("enqueues one immediate one-shot and stamps reminderCreatedAt", async () => {
    const publisher = new FakePublisher();
    const service = new TaskService(publisher);

    await service.enqueueTelegramTask(eventReminderTaskExample, {
      auth,
      requestId: "req-1",
    });

    expect(publisher.calls).toHaveLength(1);
    const call = publisher.calls[0];
    // event ends in the future; createdAt = now => the "created" point is due now => immediate
    expect(call.opts?.schedule?.delaySeconds).toBeUndefined();
    expect(
      call.opts?.jobId?.startsWith("event_tenant-1_event-1-telegram-reminders_"),
    ).toBe(true);
    // full event schedule carried for the processor, with createdAt stamped
    expect(call.payload.schedule?.offsetsBeforeEnd).toEqual([
      43200, 21600, 10800, 3600, 1800, 0,
    ]);
    expect(call.payload.schedule?.eventEndsAt).toBe(eventReminderTaskExample.schedule.eventEndsAt);
    expect(typeof call.payload.schedule?.reminderCreatedAt).toBe("string");
  });

  it("does not enqueue when the event has already ended", async () => {
    const publisher = new FakePublisher();
    const service = new TaskService(publisher);

    const result = await service.enqueueTelegramTask(
      {
        ...eventReminderTaskExample,
        schedule: {
          ...eventReminderTaskExample.schedule,
          eventEndsAt: "2020-01-01T00:00:00.000Z",
        },
      },
      { auth, requestId: "req-1" },
    );

    expect(result).toEqual({ queued: true });
    expect(publisher.calls).toHaveLength(0);
  });
});
