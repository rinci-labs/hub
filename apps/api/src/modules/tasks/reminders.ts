// seconds before event end: 12h, 6h, 3h, 1h, 30m, end
export const DEFAULT_EVENT_REMINDER_OFFSETS = [43200, 21600, 10800, 3600, 1800, 0];
export const DEFAULT_DAILY_INTERVAL_SECONDS = 86400; // daily phase
export const MAX_DELAY_SECONDS = 43200; // BullMQ delay planning cap (12h)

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

  const offsetPhaseStartMs =
    offsets.length > 0 ? endMs - Math.max(...offsets) * 1000 : endMs;

  if (dailyInterval > 0) {
    for (let n = 1; ; n++) {
      const tickMs = createdMs + n * dailyInterval * 1000;
      if (tickMs >= offsetPhaseStartMs) break;
      points.push({ label: "daily", fireAt: new Date(tickMs).toISOString() });
    }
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

export function dueReminders(
  plan: ReminderPoint[],
  now: string,
  toleranceSeconds = 0,
): ReminderPoint[] {
  const threshold = toMs(now) + toleranceSeconds * 1000;
  return plan.filter((p) => toMs(p.fireAt) <= threshold);
}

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
