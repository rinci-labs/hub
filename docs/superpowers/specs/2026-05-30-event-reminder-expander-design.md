# Event Reminder Expander — Design

Date: 2026-05-30

## Problem

The task scheduling system ([src/modules/tasks/service.ts](../../../src/modules/tasks/service.ts),
[src/libs/queue-publisher.ts](../../../src/libs/queue-publisher.ts)) supports exactly one of
`delaySeconds | cron | everyMinutes` per task. `runImmediately` only means "fire the first
cron tick immediately on register" — it does not change the interval shape.

That makes a flat cadence only. It cannot express an escalating, event-anchored reminder
sequence such as:

```
on create → every day → H-12h → H-6h → H-3h → H-1h → H-30m → on event end
```

The gap shrinks each step, which a single fixed repeat cannot produce. A further constraint:
Cloudflare Queues / the schema `delaySeconds` cap is **43200s (12h)**, so a reminder more than
12h out cannot be enqueued as a single one-shot.

## Goal

A pure, isolated planner that expands an event end time into an ordered list of reminder
send-points, plus helpers that let a worker drive a self-rescheduling chain within the 12h
delay cap. No database, works on both Cloudflare Queues and BullMQ.

## Decisions

- **Offsets:** config constant, overridable per call.
- **12h cap:** self-rescheduling chain — each fired reminder re-enqueues the next; helper
  clamps the next wake to ≤12h.
- **Daily anchor:** every 24h from `createdAt` (no timezone/clock-hour logic).
- **Scope of this build:** expander + helpers + tests only. Worker chain wiring is a follow-up.

## Unit: `src/modules/tasks/reminders.ts`

Pure module, no I/O. Time is passed in (`now`, `createdAt`, `eventEndsAt` as ISO strings) so
it is deterministic and testable.

### Constants

```ts
// seconds before event end
export const DEFAULT_EVENT_REMINDER_OFFSETS = [43200, 21600, 10800, 3600, 1800, 0]; // 12h,6h,3h,1h,30m,end
export const DEFAULT_DAILY_INTERVAL_SECONDS = 86400; // daily phase
export const MAX_DELAY_SECONDS = 43200;              // Cloudflare / schema cap (12h)
```

### Types

```ts
type ReminderLabel = "created" | "daily" | "offset";

interface ReminderPoint {
  label: ReminderLabel;
  fireAt: string;          // absolute ISO
  offsetBeforeEnd?: number; // seconds, present when label === "offset"
}

interface NextWake {
  fireAt: string;          // absolute ISO of the next future send-point
  delaySeconds: number;    // min(fireAt - now, MAX_DELAY_SECONDS)
  clamped: boolean;        // true when the real fireAt is further than MAX_DELAY_SECONDS
}
```

### `planEventReminders(input): ReminderPoint[]`

Input: `{ eventEndsAt, createdAt, offsetsBeforeEnd?, dailyIntervalSeconds? }`.

Build the ordered send-point list:

1. `created` @ `createdAt`.
2. `daily` ticks: `createdAt + n*dailyInterval` for n = 1,2,... **while** the tick is strictly
   before the start of the offset phase, defined as `eventEndsAt − max(offsetsBeforeEnd)`.
3. one `offset` point per offset: `eventEndsAt − offset` (so offset `0` = event end exactly).

Then: drop any point with `fireAt <= createdAt`, dedupe by `fireAt` (offset points win over
daily on collision), sort ascending. Return.

Edge cases:
- `eventEndsAt <= createdAt` → return `[]` (event already over).
- offset phase start `<= createdAt` → no daily points; offsets still in past are dropped.

### `dueReminders(plan, now, toleranceSeconds = 0): ReminderPoint[]`

A point is "due" when `fireAt <= now + toleranceSeconds`. Return all such points. The worker
calls this on wake to decide what to actually send; `toleranceSeconds` absorbs scheduler
jitter so a point firing slightly early still counts as due.

### `nextWake(plan, now): NextWake | null`

Find the earliest point with `fireAt > now`. If none → `null` (chain ends).
Else `delaySeconds = min(secondsBetween(now, fireAt), MAX_DELAY_SECONDS)`,
`clamped = (fireAt - now) > MAX_DELAY_SECONDS`.

### Why the clamp covers everything

The daily gap (24h) exceeds the 12h cap. When the next send-point is >12h out, `nextWake`
returns `delaySeconds = 43200, clamped = true`. The worker wakes early, finds nothing due
(`dueReminders` empty), and reschedules. When the point is ≤12h out, it wakes exactly at
`fireAt` and sends. One mechanism handles the daily phase, the escalating phase, and the
Cloudflare cap.

## Integration (follow-up, not this build)

[src/infra/task-processor.ts](../../../src/infra/task-processor.ts) `processTaskQueueJob`:
after a reminder send, if the job carries `eventEndsAt`, recompute the plan, call `nextWake`,
and re-enqueue self with that `delaySeconds`. Chain terminates when `nextWake` returns `null`.
The `created` send-point replaces the BullMQ `immediately` flag for event reminders; the flat
`everyMinutes` + `runImmediately` path stays unchanged for non-event tasks.

## Tests — `tests/reminders.test.ts`

- plan shape: `created` + daily ticks + one point per offset, sorted ascending.
- daily phase stops before the offset phase start (no daily inside the last 12h).
- dedupe: collision between a daily tick and an offset keeps the offset.
- drops points at/before `createdAt`; returns `[]` when `eventEndsAt <= createdAt`.
- custom `offsetsBeforeEnd` / `dailyIntervalSeconds` override the defaults.
- `nextWake` clamps to 43200 with `clamped: true` when next point >12h out; exact delay and
  `clamped: false` when ≤12h; `null` past event end.
- `dueReminders` returns points reached by `now`, respects tolerance.
