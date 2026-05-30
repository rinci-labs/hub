import ky from "ky";
import { logger } from "../libs/logger";
import type {
  TaskQueueJob,
  TelegramTaskJob,
  WebhookTaskJob,
} from "../modules/tasks/schema";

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

export async function processTaskQueueJob(
  data: TaskQueueJob,
  id?: string,
): Promise<void> {
  switch (data.kind) {
    case "webhook":
      await new WebhookTaskProcessor(data, id).process();
      return;
    case "telegram":
      await new TelegramTaskProcessor(data, id).process();
      return;
  }
}
