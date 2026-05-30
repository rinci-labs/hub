import { describe, expect, it } from "bun:test";

import { TaskModel } from "../src/modules/tasks/schema";

const base = {
  kind: "telegram" as const,
  name: "notifications.telegram.reminder",
  payload: {
    url: "https://api.telegram.org/bottoken/sendMessage",
    body: { chat_id: "-1", text: "hi" },
  },
};

describe("TaskScheduleSchema event-reminder mode", () => {
  it("accepts offsetsBeforeEnd + eventEndsAt", () => {
    const parsed = TaskModel.taskSendBody.safeParse({
      ...base,
      schedule: {
        eventEndsAt: "2026-06-05T12:00:00.000Z",
        offsetsBeforeEnd: [43200, 21600, 0],
        dailyIntervalSeconds: 86400,
        runImmediately: true,
        key: "event-1",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects offsetsBeforeEnd without eventEndsAt", () => {
    const parsed = TaskModel.taskSendBody.safeParse({
      ...base,
      schedule: { offsetsBeforeEnd: [3600, 0] },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects mixing offsetsBeforeEnd with cron", () => {
    const parsed = TaskModel.taskSendBody.safeParse({
      ...base,
      schedule: {
        cron: "*/5 * * * *",
        offsetsBeforeEnd: [3600, 0],
        eventEndsAt: "2026-06-05T12:00:00.000Z",
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects an empty offsetsBeforeEnd array", () => {
    const parsed = TaskModel.taskSendBody.safeParse({
      ...base,
      schedule: {
        offsetsBeforeEnd: [],
        eventEndsAt: "2026-06-05T12:00:00.000Z",
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("still accepts the existing everyMinutes mode", () => {
    const parsed = TaskModel.taskSendBody.safeParse({
      ...base,
      schedule: { everyMinutes: 30, eventEndsAt: "2026-06-05T12:00:00.000Z" },
    });
    expect(parsed.success).toBe(true);
  });
});
