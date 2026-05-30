# Event Reminder Expander Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pure module that expands an event end time into an ordered list of reminder send-points, plus helpers (`dueReminders`, `nextWake`) that let a worker drive a self-rescheduling chain within the 12h delay cap.

**Architecture:** One isolated, I/O-free file `src/modules/tasks/reminders.ts`. All time is passed in as ISO strings so functions are deterministic. `planEventReminders` produces absolute send-points (created + daily ticks + per-offset points). `nextWake` clamps the next wake to ≤12h (43200s) so daily gaps and the Cloudflare cap are handled by one mechanism. Worker wiring is out of scope.

**Tech Stack:** TypeScript, `bun test`. No new dependencies.

Spec: [docs/superpowers/specs/2026-05-30-event-reminder-expander-design.md](../specs/2026-05-30-event-reminder-expander-design.md)

---

### Task 1: Constants, types, and `planEventReminders`

**Files:**
- Create: `src/modules/tasks/reminders.ts`
- Test: `tests/reminders.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/reminders.test.ts`:

```ts
import { describe, expect, it } from "bun:test";

import {
  DEFAULT_EVENT_REMINDER_OFFSETS,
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/reminders.test.ts`
Expected: FAIL — cannot resolve `../src/modules/tasks/reminders` / `planEventReminders is not a function`.

- [ ] **Step 3: Write minimal implementation**

Create `src/modules/tasks/reminders.ts`:

```ts
// seconds before event end: 12h, 6h, 3h, 1h, 30m, end
export const DEFAULT_EVENT_REMINDER_OFFSETS = [43200, 21600, 10800, 3600, 1800, 0];
export const DEFAULT_DAILY_INTERVAL_SECONDS = 86400; // daily phase
export const MAX_DELAY_SECONDS = 43200; // Cloudflare / schema cap (12h)

export type ReminderLabel = "created" | "daily" | "offset";

export interface ReminderPoint {
  label: ReminderLabel;
  fireAt: string; // absolute ISO
  offsetBeforeEnd?: number; // seconds, present when label === "offset"
}

export interface PlanEventRemindersInput {
  eventEndsAt: string;
  createdAt: string;
  offsetsBeforeEnd?: number[];
  dailyIntervalSeconds?: number;
}

function toMs(iso: string): number {
  return new Date(iso).getTime();
}

export function planEventReminders(
  input: PlanEventRemindersInput,
): ReminderPoint[] {
  const offsets = input.offsetsBeforeEnd ?? DEFAULT_EVENT_REMINDER_OFFSETS;
  const dailyInterval =
    input.dailyIntervalSeconds ?? DEFAULT_DAILY_INTERVAL_SECONDS;
  const createdMs = toMs(input.createdAt);
  const endMs = toMs(input.eventEndsAt);

  if (endMs <= createdMs) return [];

  const points: ReminderPoint[] = [
    { label: "created", fireAt: input.createdAt },
  ];

  const offsetPhaseStartMs = endMs - Math.max(...offsets) * 1000;
  for (let n = 1; ; n++) {
    const tickMs = createdMs + n * dailyInterval * 1000;
    if (tickMs >= offsetPhaseStartMs) break;
    points.push({ label: "daily", fireAt: new Date(tickMs).toISOString() });
  }

  for (const offset of offsets) {
    points.push({
      label: "offset",
      fireAt: new Date(endMs - offset * 1000).toISOString(),
      offsetBeforeEnd: offset,
    });
  }

  // dedupe by fireAt (offset wins over daily); drop non-created points at/before createdAt
  const byFire = new Map<string, ReminderPoint>();
  for (const p of points) {
    if (p.label !== "created" && toMs(p.fireAt) <= createdMs) continue;
    const existing = byFire.get(p.fireAt);
    if (!existing) {
      byFire.set(p.fireAt, p);
    } else if (existing.label !== "offset" && p.label === "offset") {
      byFire.set(p.fireAt, p);
    }
  }

  return Array.from(byFire.values()).sort(
    (a, b) => toMs(a.fireAt) - toMs(b.fireAt),
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/reminders.test.ts`
Expected: PASS (5 tests in `planEventReminders`).

- [ ] **Step 5: Commit**

```bash
git add tests/reminders.test.ts src/modules/tasks/reminders.ts
git commit -m "feat(tasks): add planEventReminders send-point expander"
```

---

### Task 2: `dueReminders`

**Files:**
- Modify: `src/modules/tasks/reminders.ts`
- Test: `tests/reminders.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/reminders.test.ts`:

```ts
import { dueReminders } from "../src/modules/tasks/reminders";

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/reminders.test.ts`
Expected: FAIL — `dueReminders is not a function`.

- [ ] **Step 3: Write minimal implementation**

Append to `src/modules/tasks/reminders.ts`:

```ts
export function dueReminders(
  plan: ReminderPoint[],
  now: string,
  toleranceSeconds = 0,
): ReminderPoint[] {
  const threshold = toMs(now) + toleranceSeconds * 1000;
  return plan.filter((p) => toMs(p.fireAt) <= threshold);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/reminders.test.ts`
Expected: PASS (all `planEventReminders` + `dueReminders` tests).

- [ ] **Step 5: Commit**

```bash
git add tests/reminders.test.ts src/modules/tasks/reminders.ts
git commit -m "feat(tasks): add dueReminders helper"
```

---

### Task 3: `nextWake` (12h clamp)

**Files:**
- Modify: `src/modules/tasks/reminders.ts`
- Test: `tests/reminders.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/reminders.test.ts`:

```ts
import { MAX_DELAY_SECONDS, nextWake } from "../src/modules/tasks/reminders";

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/reminders.test.ts`
Expected: FAIL — `nextWake is not a function`.

- [ ] **Step 3: Write minimal implementation**

Append to `src/modules/tasks/reminders.ts`:

```ts
export interface NextWake {
  fireAt: string; // absolute ISO of the next future send-point
  delaySeconds: number; // min(fireAt - now, MAX_DELAY_SECONDS)
  clamped: boolean; // true when the real fireAt is further than MAX_DELAY_SECONDS
}

export function nextWake(plan: ReminderPoint[], now: string): NextWake | null {
  const nowMs = toMs(now);
  let next: ReminderPoint | undefined;
  for (const p of plan) {
    if (toMs(p.fireAt) <= nowMs) continue;
    if (!next || toMs(p.fireAt) < toMs(next.fireAt)) next = p;
  }
  if (!next) return null;

  const diffSeconds = Math.ceil((toMs(next.fireAt) - nowMs) / 1000);
  const clamped = diffSeconds > MAX_DELAY_SECONDS;
  return {
    fireAt: next.fireAt,
    delaySeconds: clamped ? MAX_DELAY_SECONDS : diffSeconds,
    clamped,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/reminders.test.ts`
Expected: PASS (all reminder tests).

- [ ] **Step 5: Typecheck and commit**

```bash
bun run typecheck
git add tests/reminders.test.ts src/modules/tasks/reminders.ts
git commit -m "feat(tasks): add nextWake with 12h delay clamp"
```

---

## Notes for the engineer

- `bun test` discovers all `tests/*.test.ts`. Run the whole suite once at the end (`bun test`) to confirm nothing else broke.
- No worker wiring in this plan — `processTaskQueueJob` integration is a deliberate follow-up (see spec "Integration").
- Keep functions pure: never call `Date.now()` inside `reminders.ts`; callers pass `now`.
