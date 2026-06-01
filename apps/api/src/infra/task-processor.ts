import ky from "ky";
import { logger } from "../libs/logger";
import type {
  TaskQueueJob,
  TelegramTaskJob,
  WebhookTaskJob,
} from "../modules/tasks/schema";
import {
  dueReminders,
  nextWake,
  planEventReminders,
} from "../modules/tasks/reminders";

export class WebhookTaskProcessor {
  constructor(
    private readonly data: WebhookTaskJob,
    private readonly jobId?: string,
  ) {}

  async process(): Promise<void> {
    logger.info(
      {
        jobId: this.jobId,
        taskName: this.data.name,
        requestId: this.data.requestId,
      },
      "Processing webhook action task",
    );

    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-hub-task-kind": this.data.kind,
      "x-hub-task-name": this.data.name,
    };
    if (this.jobId) headers["x-hub-task-id"] = this.jobId;
    if (this.data.requestId) headers["x-request-id"] = this.data.requestId;

    const response = await ky.post(this.data.webhook.url, {
      headers,
      json: {
        name: this.data.name,
        payload: this.data.payload ?? {},
        requestId: this.data.requestId ?? null,
        userId: this.data.userId ?? null,
        apiKeyId: this.data.apiKeyId ?? null,
      },
      throwHttpErrors: false,
    });

    if (!response.ok) {
      throw new Error(`Webhook action failed with status ${response.status}`);
    }

    logger.info(
      {
        jobId: this.jobId,
        taskName: this.data.name,
        status: response.status,
      },
      "Webhook action task completed",
    );
  }
}

export class TelegramTaskProcessor {
  constructor(
    private readonly data: TelegramTaskJob,
    private readonly jobId?: string,
  ) {}

  async process(): Promise<void> {
    logger.info(
      {
        jobId: this.jobId,
        taskName: this.data.name,
        requestId: this.data.requestId,
      },
      "Processing Telegram task",
    );

    const response = await ky.post(this.data.payload.url, {
      json: this.data.payload.body,
      throwHttpErrors: false,
    });

    if (!response.ok) {
      throw new Error(`Telegram task failed with status ${response.status}`);
    }

    logger.info(
      {
        jobId: this.jobId,
        taskName: this.data.name,
        status: response.status,
      },
      "Telegram task completed",
    );
  }
}

export interface EventReminderDeps {
  now?: string;
  send?: (data: TaskQueueJob, id?: string) => Promise<void>;
  reschedule?: (data: TaskQueueJob, jobId: string, delaySeconds?: number) => Promise<void>;
}

function isEventReminderJob(
  data: TaskQueueJob,
): data is TaskQueueJob & {
  schedule: {
    offsetsBeforeEnd: number[];
    eventEndsAt: string;
    reminderCreatedAt?: string;
    reminderCursor?: string;
    dailyIntervalSeconds?: number;
    key?: string;
  };
} {
  return Boolean(data.schedule?.offsetsBeforeEnd && data.schedule.eventEndsAt);
}

export async function processEventReminderJob(
  data: TaskQueueJob & {
    schedule: {
      offsetsBeforeEnd: number[];
      eventEndsAt: string;
      reminderCreatedAt?: string;
      reminderCursor?: string;
      dailyIntervalSeconds?: number;
      key?: string;
    };
  },
  deps: EventReminderDeps = {},
): Promise<void> {
  const now = deps.now ?? new Date().toISOString();
  const send =
    deps.send ??
    (async (jobData, id) => {
      switch (jobData.kind) {
        case "webhook":
          await new WebhookTaskProcessor(jobData, id).process();
          return;
        case "telegram":
          await new TelegramTaskProcessor(jobData, id).process();
          return;
      }
    });
  const reschedule =
    deps.reschedule ??
    (async (jobData, jobId, delaySeconds) => {
      const { TaskService } = await import("../modules/tasks/service");
      await TaskService.enqueueReminderContinuation(jobData, {
        jobId,
        delaySeconds,
      });
    });

  const schedule = data.schedule;
  const createdAt = schedule.reminderCreatedAt ?? now;
  const cursorMs = schedule.reminderCursor
    ? new Date(schedule.reminderCursor).getTime()
    : -Infinity;

  const plan = planEventReminders({
    eventEndsAt: schedule.eventEndsAt,
    createdAt,
    offsetsBeforeEnd: schedule.offsetsBeforeEnd,
    dailyIntervalSeconds: schedule.dailyIntervalSeconds,
  });

  // Points already reached by now, not yet fired (newer than the cursor).
  const fresh = dueReminders(plan, now, 60).filter(
    (p) => new Date(p.fireAt).getTime() > cursorMs,
  );

  let nextCursor = schedule.reminderCursor;
  if (fresh.length > 0) {
    await send(data);
    nextCursor = fresh[fresh.length - 1].fireAt;
  }

  const wake = nextWake(plan, now);
  if (wake) {
    const nextData: TaskQueueJob = {
      ...data,
      schedule: { ...data.schedule, reminderCursor: nextCursor },
    };
    // BullMQ forbids ":" in custom job ids; key on epoch ms with "_" separator.
    const jobId = `event_${schedule.key ?? "default"}_${new Date(wake.fireAt).getTime()}`;
    await reschedule(nextData, jobId, wake.delaySeconds);
  }
}

export async function processTaskQueueJob(
  data: TaskQueueJob,
  id?: string,
): Promise<void> {
  if (isEventReminderJob(data)) {
    await processEventReminderJob(data);
    return;
  }
  switch (data.kind) {
    case "webhook":
      await new WebhookTaskProcessor(data, id).process();
      return;
    case "telegram":
      await new TelegramTaskProcessor(data, id).process();
      return;
  }
}
