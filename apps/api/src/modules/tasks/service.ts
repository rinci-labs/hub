import { QueuePublisher } from "../../libs/queue-publisher";
import type { AuthContext } from "../auth/types";
import { ErrorResponses } from "../../libs/errors";
import type { TaskModel, TaskQueueJob, TaskSchedule } from "./schema";
import {
  dueReminders,
  nextWake,
  planEventReminders,
} from "./reminders";

type TaskPublisher = Pick<QueuePublisher<TaskQueueJob>, "enqueue">;

const taskPublisher = new QueuePublisher<TaskQueueJob>({
  bullQueueName: "task",
  getBullQueue: async () => {
    const { getTaskQueue } = await import("../../libs/queue");
    return getTaskQueue();
  },
});

async function sha256(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function everyMinutesToCron(minutes: number): string {
  return minutes === 1 ? "* * * * *" : `*/${minutes} * * * *`;
}

function subtractSeconds(value: string, seconds: number): string {
  return new Date(new Date(value).getTime() - seconds * 1000).toISOString();
}

function isEventReminderSchedule(
  schedule: TaskSchedule | undefined,
): schedule is TaskSchedule & {
  offsetsBeforeEnd: number[];
  eventEndsAt: string;
} {
  return Boolean(schedule?.offsetsBeforeEnd && schedule.eventEndsAt);
}

export function normalizeTaskSchedule(
  schedule: TaskSchedule | undefined,
): TaskSchedule | undefined {
  if (!schedule) return undefined;

  const normalized: TaskSchedule = { ...schedule };
  if (normalized.everyMinutes && !normalized.cron) {
    normalized.cron = everyMinutesToCron(normalized.everyMinutes);
  }
  if (
    normalized.eventEndsAt &&
    normalized.endAt === undefined &&
    !normalized.offsetsBeforeEnd
  ) {
    normalized.endAt = subtractSeconds(
      normalized.eventEndsAt,
      normalized.endBeforeSeconds ?? 0,
    );
  }
  return normalized;
}

export async function buildScheduleJobId(input: {
  tenantId: string;
  kind: TaskQueueJob["kind"];
  name: string;
  schedule: TaskSchedule | undefined;
  payload: unknown;
  target: string;
}): Promise<string | undefined> {
  if (!input.schedule?.cron) return undefined;
  // Scoped by tenant so two tenants using the same schedule key never
  // overwrite each other's schedulers.
  return input.schedule.key
    ? `cron:${input.tenantId}:${input.schedule.key}`
    : `cron:${input.tenantId}:${await sha256(
        `${input.kind}:${input.name}:${input.target}:${input.schedule.cron}:${input.schedule.timezone ?? ""}:${input.schedule.startAt ?? ""}:${input.schedule.endAt ?? ""}:${JSON.stringify(input.payload ?? {})}`,
      )}`;
}

/** Job id of one event-reminder step; tenant-scoped, no ":" (BullMQ forbids it). */
export function eventReminderJobId(
  tenantId: string | null | undefined,
  key: string | undefined,
  fireAt: string,
): string {
  const scope = tenantId ? `${tenantId}_` : "";
  return `event_${scope}${(key ?? "default").replaceAll(":", "_")}_${new Date(fireAt).getTime()}`;
}

function tenantIdOf(auth: AuthContext | undefined): string {
  if (!auth?.tenant) throw ErrorResponses.forbidden("No tenant selected for this task");
  return auth.tenant.id;
}

export class TaskService {
  constructor(private readonly publisher: TaskPublisher = taskPublisher) {}

  private async enqueueEventReminderStep(
    name: "webhook" | "telegram",
    payload: TaskQueueJob,
    schedule: TaskSchedule & { offsetsBeforeEnd: number[]; eventEndsAt: string },
  ): Promise<TaskModel["queueResponse"]> {
    const now = new Date().toISOString();
    const createdAt = schedule.reminderCreatedAt ?? now;

    // Stamp createdAt onto the payload schedule so the processor rebuilds the same plan.
    if (payload.schedule) {
      payload.schedule = { ...payload.schedule, reminderCreatedAt: createdAt };
    }

    const plan = planEventReminders({
      eventEndsAt: schedule.eventEndsAt,
      createdAt,
      offsetsBeforeEnd: schedule.offsetsBeforeEnd,
      dailyIntervalSeconds: schedule.dailyIntervalSeconds,
    });

    const due = dueReminders(plan, now);
    const wake = nextWake(plan, now);
    if (due.length === 0 && !wake) {
      return { queued: true }; // event already over
    }

    const fireAt = due.length > 0 ? now : wake!.fireAt;
    const stepSchedule: TaskSchedule =
      due.length > 0 ? {} : { delaySeconds: wake!.delaySeconds };
    // BullMQ forbids ":" in custom job ids, and ISO timestamps contain ":",
    // so key on epoch ms with a "_" separator.
    const jobId = eventReminderJobId(payload.tenantId, schedule.key, fireAt);

    await this.publisher.enqueue(name, payload, {
      jobId,
      schedule: stepSchedule,
      logContext: {
        taskName: payload.name,
      },
    });

    return { queued: true };
  }

  async enqueueReminderContinuation(
    data: TaskQueueJob,
    opts: { delaySeconds?: number; jobId: string },
  ): Promise<void> {
    await this.publisher.enqueue(data.kind, data, {
      jobId: opts.jobId,
      schedule: opts.delaySeconds ? { delaySeconds: opts.delaySeconds } : {},
      logContext: {
        taskName: data.name,
      },
    });
  }

  static enqueueReminderContinuation(
    data: TaskQueueJob,
    opts: { delaySeconds?: number; jobId: string },
  ): Promise<void> {
    return new TaskService().enqueueReminderContinuation(data, opts);
  }

  async enqueueTask(
    data: TaskModel["taskSendBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    if (data.kind === "telegram") {
      return this.enqueueTelegramTask(data, opts);
    }
    return this.enqueueWebhookTask(data, opts);
  }

  async enqueueWebhookTask(
    data: TaskModel["webhookTaskBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    const schedule = normalizeTaskSchedule(data.schedule);
    const payload: TaskQueueJob = {
      ...data,
      schedule,
      tenantId: tenantIdOf(opts?.auth),
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
    };
    if (isEventReminderSchedule(schedule)) {
      return this.enqueueEventReminderStep("webhook", payload, schedule);
    }
    const jobId = await buildScheduleJobId({
      tenantId: payload.tenantId as string,
      kind: "webhook",
      name: data.name,
      schedule,
      payload: data.payload,
      target: data.webhook.url,
    });

    await this.publisher.enqueue("webhook", payload, {
      jobId,
      schedule,
      logContext: {
        taskName: payload.name,
      },
    });

    return { queued: true };
  }

  async enqueueTelegramTask(
    data: TaskModel["telegramTaskBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    const schedule = normalizeTaskSchedule(data.schedule);
    const payload: TaskQueueJob = {
      ...data,
      schedule,
      tenantId: tenantIdOf(opts?.auth),
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
    };
    if (isEventReminderSchedule(schedule)) {
      return this.enqueueEventReminderStep("telegram", payload, schedule);
    }
    const jobId = await buildScheduleJobId({
      tenantId: payload.tenantId as string,
      kind: "telegram",
      name: data.name,
      schedule,
      payload: data.payload,
      target: data.payload.url,
    });

    await this.publisher.enqueue("telegram", payload, {
      jobId,
      schedule,
      logContext: {
        taskName: payload.name,
      },
    });

    return { queued: true };
  }

  static enqueueTask(
    data: TaskModel["taskSendBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    return new TaskService().enqueueTask(data, opts);
  }

  static enqueueWebhookTask(
    data: TaskModel["webhookTaskBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    return new TaskService().enqueueWebhookTask(data, opts);
  }

  static enqueueTelegramTask(
    data: TaskModel["telegramTaskBody"],
    opts?: {
      requestId?: string;
      auth?: AuthContext;
    },
  ): Promise<TaskModel["queueResponse"]> {
    return new TaskService().enqueueTelegramTask(data, opts);
  }
}
