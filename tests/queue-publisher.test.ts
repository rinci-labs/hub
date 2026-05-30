import { afterEach, describe, expect, it } from "bun:test";

import { QueuePublisher } from "../src/libs/queue-publisher";
import { logger } from "../src/libs/logger";

const originalInfo = logger.info.bind(logger);

afterEach(() => {
  logger.info = originalInfo;
});

describe("QueuePublisher", () => {
  it("maps cron and delayed schedules to BullMQ job options", async () => {
    logger.info = (() => {}) as typeof logger.info;
    const calls: Array<{
      name: string;
      data: { ok: true };
      opts?: {
        jobId?: string;
        delay?: number;
        repeat?: {
          pattern: string;
          tz?: string;
          startDate?: string;
          endDate?: string;
          limit?: number;
          immediately?: boolean;
          key?: string;
        };
      };
    }> = [];
    const publisher = new QueuePublisher<{ ok: true }>({
      cloudflareBinding: "MISSING_TEST_QUEUE",
      bullQueueName: "task",
      getBullQueue: async () => ({
        add: async (name, data, opts) => {
          calls.push({ name, data, opts });
        },
      }),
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
        name: "webhook",
        data: { ok: true },
        opts: {
          jobId: "cron:job-1",
          repeat: {
            pattern: "*/15 * * * *",
            tz: "Asia/Jakarta",
            startDate: "2026-06-01T00:00:00.000Z",
            endDate: "2026-06-30T00:00:00.000Z",
            limit: 20,
            immediately: true,
            key: "daily-digest",
          },
        },
      },
      {
        name: "webhook",
        data: { ok: true },
        opts: {
          delay: 30000,
        },
      },
    ]);
  });
});
