import { QueuePublisher } from "../../libs/queue-publisher";
import type { AuthContext } from "../auth/types";
import type { TaskModel, TaskQueueJob, TaskSchedule } from "./schema";

type TaskPublisher = Pick<QueuePublisher<TaskQueueJob>, "enqueue">;

const taskPublisher = new QueuePublisher<TaskQueueJob>({
  cloudflareBinding: "TASK_QUEUE",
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

export function normalizeTaskSchedule(
  schedule: TaskSchedule | undefined,
): TaskSchedule | undefined {
  if (!schedule) return undefined;

  const normalized: TaskSchedule = { ...schedule };
  if (normalized.everyMinutes && !normalized.cron) {
    normalized.cron = everyMinutesToCron(normalized.everyMinutes);
  }
  if (normalized.eventEndsAt && normalized.endAt === undefined) {
    normalized.endAt = subtractSeconds(
      normalized.eventEndsAt,
      normalized.endBeforeSeconds ?? 0,
    );
  }
  return normalized;
}

async function buildScheduleJobId(input: {
  kind: TaskQueueJob["kind"];
  name: string;
  schedule: TaskSchedule | undefined;
  payload: unknown;
  target: string;
}): Promise<string | undefined> {
  if (!input.schedule?.cron) return undefined;
  return input.schedule.key
    ? `cron:${input.schedule.key}`
    : `cron:${await sha256(
        `${input.kind}:${input.name}:${input.target}:${input.schedule.cron}:${input.schedule.timezone ?? ""}:${input.schedule.startAt ?? ""}:${input.schedule.endAt ?? ""}:${JSON.stringify(input.payload ?? {})}`,
      )}`;
}

export class TaskService {
  constructor(private readonly publisher: TaskPublisher = taskPublisher) {}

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
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
    };
    const jobId = await buildScheduleJobId({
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
        requestId: payload.requestId,
        userId: payload.userId,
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
      requestId: opts?.requestId,
      userId: opts?.auth?.user.id,
      apiKeyId: opts?.auth?.apiKeyId,
    };
    const jobId = await buildScheduleJobId({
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
        requestId: payload.requestId,
        userId: payload.userId,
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
