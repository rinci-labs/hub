import { describe, expect, it } from "bun:test";

import { QueuePublisher, toBullId, type BullQueueLike } from "../src/libs/queue-publisher";

type Call =
  | { type: "add"; name: string; data: { ok: true }; opts?: unknown }
  | { type: "scheduler"; id: string; repeat: unknown; template: unknown };

function fakeQueue(calls: Call[]): BullQueueLike<{ ok: true }> {
  return {
    add: async (name, data, opts) => {
      calls.push({ type: "add", name, data, opts });
    },
    upsertJobScheduler: async (id, repeat, template) => {
      calls.push({ type: "scheduler", id, repeat, template });
    },
  };
}

describe("QueuePublisher", () => {
  it("maps cron schedules to BullMQ job schedulers and delays to job options", async () => {
    const calls: Call[] = [];
    const publisher = new QueuePublisher<{ ok: true }>({
      bullQueueName: "task",
      getBullQueue: async () => fakeQueue(calls),
    });

    await publisher.enqueue("webhook", { ok: true }, {
      jobId: "cron:job-1",
      schedule: {
        cron: "*/15 * * * *",
        timezone: "Asia/Jakarta",
        startAt: "2026-06-01T00:00:00.000Z",
        endAt: "2026-06-30T00:00:00.000Z",
        limit: 20,
        runImmediately: true,
        key: "daily-digest",
      },
    });
    await publisher.enqueue("webhook", { ok: true }, {
      schedule: { delaySeconds: 30 },
    });

    expect(calls).toEqual([
      {
        type: "scheduler",
        id: "cron_job-1",
        repeat: {
          pattern: "*/15 * * * *",
          tz: "Asia/Jakarta",
          startDate: "2026-06-01T00:00:00.000Z",
          endDate: "2026-06-30T00:00:00.000Z",
          limit: 20,
          immediately: true,
        },
        template: { name: "webhook", data: { ok: true } },
      },
      { type: "add", name: "webhook", data: { ok: true }, opts: { delay: 30000 } },
    ]);
  });

  it("strips colons from BullMQ ids", () => {
    expect(toBullId("cron:tenant:key")).toBe("cron_tenant_key");
  });

  it("wraps queue failures in a queue error", async () => {
    const publisher = new QueuePublisher<{ ok: true }>({
      bullQueueName: "task",
      getBullQueue: async () => {
        throw new Error("redis down");
      },
    });

    await expect(publisher.enqueue("webhook", { ok: true })).rejects.toMatchObject({
      code: "QUEUE_ERROR",
    });
  });
});
