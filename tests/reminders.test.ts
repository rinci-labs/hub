import { describe, expect, it } from "bun:test";

import {
  DEFAULT_EVENT_REMINDER_OFFSETS,
  MAX_DELAY_SECONDS,
  dueReminders,
  nextWake,
  planEventReminders,
} from "../src/modules/tasks/reminders";

const createdAt = "2026-06-01T00:00:00.000Z";
const eventEndsAt = "2026-06-05T12:00:00.000Z"; // 4.5 days after created

describe("planEventReminders", () => {
  it("produces created + daily ticks + one point per offset, sorted ascending", () => {
    const plan = planEventReminders({ createdAt, eventEndsAt });

    // created + 3 daily (06-02,06-03,06-04 @00:00) + 6 offsets
    expect(plan).toHaveLength(1 + 3 + DEFAULT_EVENT_REMINDER_OFFSETS.length);

    expect(plan[0]).toEqual({ label: "created", fireAt: createdAt });

    const dailies = plan.filter((p) => p.label === "daily").map((p) => p.fireAt);
    expect(dailies).toEqual([
      "2026-06-02T00:00:00.000Z",
      "2026-06-03T00:00:00.000Z",
      "2026-06-04T00:00:00.000Z",
    ]);

    const offsets = plan.filter((p) => p.label === "offset");
    expect(offsets.map((p) => p.fireAt)).toEqual([
      "2026-06-05T00:00:00.000Z", // 12h
      "2026-06-05T06:00:00.000Z", // 6h
      "2026-06-05T09:00:00.000Z", // 3h
      "2026-06-05T11:00:00.000Z", // 1h
      "2026-06-05T11:30:00.000Z", // 30m
      "2026-06-05T12:00:00.000Z", // end
    ]);
    expect(offsets[0].offsetBeforeEnd).toBe(43200);
    expect(offsets[5].offsetBeforeEnd).toBe(0);

    // ascending
    const times = plan.map((p) => new Date(p.fireAt).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("returns [] when event ends at or before createdAt", () => {
    expect(
      planEventReminders({ createdAt, eventEndsAt: createdAt }),
    ).toEqual([]);
    expect(
      planEventReminders({
        createdAt,
        eventEndsAt: "2026-05-31T00:00:00.000Z",
      }),
    ).toEqual([]);
  });

  it("emits no daily ticks when the offset phase starts at/before createdAt", () => {
    // event ends 6h after created; max offset 12h -> offset phase start is before created
    const plan = planEventReminders({
      createdAt,
      eventEndsAt: "2026-06-01T06:00:00.000Z",
    });
    expect(plan.some((p) => p.label === "daily")).toBe(false);
    // only future offsets remain (those at/before created dropped)
    expect(plan.every((p) => new Date(p.fireAt).getTime() >= new Date(createdAt).getTime())).toBe(true);
  });

  it("honors custom offsets and daily interval", () => {
    const plan = planEventReminders({
      createdAt,
      eventEndsAt,
      offsetsBeforeEnd: [3600, 0],
      dailyIntervalSeconds: 43200, // every 12h
    });
    const offsets = plan.filter((p) => p.label === "offset");
    expect(offsets.map((p) => p.offsetBeforeEnd)).toEqual([3600, 0]);
    // daily every 12h until offset phase start (end - 1h = 06-05T11:00)
    expect(plan.filter((p) => p.label === "daily").length).toBeGreaterThan(3);
  });

  it("emits no daily ticks when dailyIntervalSeconds is zero", () => {
    const plan = planEventReminders({
      createdAt,
      eventEndsAt,
      dailyIntervalSeconds: 0,
    });
    expect(plan.some((p) => p.label === "daily")).toBe(false);
    expect(plan.filter((p) => p.label === "offset")).toHaveLength(
      DEFAULT_EVENT_REMINDER_OFFSETS.length,
    );
  });

  it("handles an empty offsets array without hanging", () => {
    const plan = planEventReminders({
      createdAt,
      eventEndsAt,
      offsetsBeforeEnd: [],
    });
    expect(plan.some((p) => p.label === "offset")).toBe(false);
    // daily ticks run up to event end
    expect(plan.filter((p) => p.label === "daily").length).toBeGreaterThan(0);
  });

  it("dedupes a daily/offset collision, keeping the offset point", () => {
    // daily every 12h; end 06-05T12:00, offset 12h -> 06-05T00:00 which is a daily multiple
    const plan = planEventReminders({
      createdAt,
      eventEndsAt,
      dailyIntervalSeconds: 43200,
    });
    const atCollision = plan.filter((p) => p.fireAt === "2026-06-05T00:00:00.000Z");
    expect(atCollision).toHaveLength(1);
    expect(atCollision[0].label).toBe("offset");
  });
});

describe("dueReminders", () => {
  const plan = planEventReminders({ createdAt, eventEndsAt });

  it("returns points whose fireAt has been reached by now", () => {
    const due = dueReminders(plan, "2026-06-02T00:00:00.000Z");
    expect(due.map((p) => p.fireAt)).toEqual([
      "2026-06-01T00:00:00.000Z", // created
      "2026-06-02T00:00:00.000Z", // daily
    ]);
  });

  it("counts a point as due within tolerance (fires slightly early)", () => {
    // 10s before the 06-02 daily, tolerance 30s -> daily counts as due
    const due = dueReminders(plan, "2026-06-01T23:59:50.000Z", 30);
    expect(due.map((p) => p.fireAt)).toContain("2026-06-02T00:00:00.000Z");
  });

  it("returns only the created point at creation time", () => {
    const due = dueReminders(plan, createdAt);
    expect(due).toHaveLength(1);
    expect(due[0].label).toBe("created");
  });
});

describe("nextWake", () => {
  const plan = planEventReminders({ createdAt, eventEndsAt });

  it("clamps to MAX_DELAY_SECONDS when next point is more than 12h out", () => {
    // from created, next point is the 06-02 daily (+24h)
    const wake = nextWake(plan, createdAt);
    expect(wake).not.toBeNull();
    expect(wake!.fireAt).toBe("2026-06-02T00:00:00.000Z");
    expect(wake!.delaySeconds).toBe(MAX_DELAY_SECONDS);
    expect(wake!.clamped).toBe(true);
  });

  it("returns exact delay when next point is within 12h", () => {
    // now between 12h and 6h offsets; next = 06-05T06:00 (5h away)
    const wake = nextWake(plan, "2026-06-05T01:00:00.000Z");
    expect(wake!.fireAt).toBe("2026-06-05T06:00:00.000Z");
    expect(wake!.delaySeconds).toBe(5 * 3600);
    expect(wake!.clamped).toBe(false);
  });

  it("returns null once all points are in the past", () => {
    expect(nextWake(plan, "2026-06-05T12:00:00.001Z")).toBeNull();
  });
});
