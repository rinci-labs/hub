import { describe, expect, it } from "bun:test";

import { processEventReminderJob } from "../src/infra/task-processor";
import type { TaskQueueJob } from "../src/modules/tasks/schema";

function makeJob(
  eventEndsAt: string,
  extra: { reminderCreatedAt?: string; reminderCursor?: string } = {},
): TaskQueueJob {
  return {
    kind: "telegram",
    name: "notifications.telegram.reminder",
    payload: {
      url: "https://api.telegram.org/bottoken/sendMessage",
      body: { chat_id: "-1", text: "hi" },
    },
    schedule: {
      eventEndsAt,
      offsetsBeforeEnd: [43200, 21600, 0],
      dailyIntervalSeconds: 86400,
      key: "event-1",
      reminderCreatedAt: extra.reminderCreatedAt ?? "2026-06-01T00:00:00.000Z",
      reminderCursor: extra.reminderCursor,
    },
  } as TaskQueueJob;
}

describe("processEventReminderJob", () => {
  it("sends the created point on the first wake and advances the cursor", async () => {
    let sent = 0;
    const rescheduled: TaskQueueJob[] = [];
    const now = "2026-06-01T00:00:00.000Z"; // == reminderCreatedAt -> created point due

    await processEventReminderJob(makeJob("2026-06-05T12:00:00.000Z"), {
      now,
      send: async () => {
        sent += 1;
      },
      reschedule: async (job) => {
        rescheduled.push(job);
      },
    });

    expect(sent).toBe(1);
    expect(rescheduled).toHaveLength(1);
    // cursor advanced to the created point's fireAt
    expect(rescheduled[0].schedule?.reminderCursor).toBe(now);
  });

  it("does not re-send an already-passed point (clamped silent wake) but reschedules", async () => {
    let sent = 0;
    const rescheduled: TaskQueueJob[] = [];
    // created already fired (cursor at createdAt); now is before the first daily tick (+24h)
    const now = "2026-06-01T06:00:00.000Z";

    await processEventReminderJob(
      makeJob("2026-06-10T12:00:00.000Z", {
        reminderCreatedAt: "2026-06-01T00:00:00.000Z",
        reminderCursor: "2026-06-01T00:00:00.000Z",
      }),
      {
        now,
        send: async () => {
          sent += 1;
        },
        reschedule: async (job) => {
          rescheduled.push(job);
        },
      },
    );

    expect(sent).toBe(0);
    expect(rescheduled).toHaveLength(1);
    // cursor unchanged because nothing new was due
    expect(rescheduled[0].schedule?.reminderCursor).toBe(
      "2026-06-01T00:00:00.000Z",
    );
  });

  it("sends the final end point and does not reschedule past event end", async () => {
    let sent = 0;
    const rescheduled: TaskQueueJob[] = [];
    // cursor just before the end point; now == event end -> end point due, no future point
    await processEventReminderJob(
      makeJob("2026-06-05T12:00:00.000Z", {
        reminderCreatedAt: "2026-06-01T00:00:00.000Z",
        reminderCursor: "2026-06-05T00:00:00.000Z",
      }),
      {
        now: "2026-06-05T12:00:00.000Z",
        send: async () => {
          sent += 1;
        },
        reschedule: async (job) => {
          rescheduled.push(job);
        },
      },
    );

    expect(sent).toBe(1);
    expect(rescheduled).toHaveLength(0);
  });
});
