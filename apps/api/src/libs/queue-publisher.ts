import { AppError, ErrorResponses } from "./errors";
import { logger } from "./logger";
import type { TaskSchedule } from "../modules/tasks/schema";

type BullQueueLike<T> = {
  add: (
    name: string,
    data: T,
    opts?: BullJobOptions,
  ) => Promise<unknown>;
};

type BullJobOptions = {
  jobId?: string;
  delay?: number;
  repeat?: BullRepeatOptions;
};

type BullRepeatOptions = {
  pattern: string;
  tz?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  immediately?: boolean;
  key?: string;
};

type QueuePublisherOptions<T> = {
  cloudflareBinding: string;
  bullQueueName: string;
  getBullQueue: () => Promise<BullQueueLike<T>>;
};

export class QueuePublisher<T> {
  constructor(private readonly options: QueuePublisherOptions<T>) {}

  private async getCloudflareQueue(): Promise<Queue<T> | undefined> {
    try {
      const mod = (await import(
        /* @vite-ignore */ "cloudflare:workers"
      )) as unknown as {
        env?: Record<string, Queue<T> | undefined>;
      };
      return mod.env?.[this.options.cloudflareBinding];
    } catch {
      return undefined;
    }
  }

  async enqueue(
    name: string,
    payload: T,
    opts?: {
      jobId?: string;
      schedule?: TaskSchedule;
      logContext?: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      const cfQueue = await this.getCloudflareQueue();
      if (cfQueue) {
        if (opts?.schedule?.cron) {
          throw ErrorResponses.serviceUnavailable(
            "Dynamic cron schedules require BullMQ",
          );
        }
        await cfQueue.send(
          payload,
          opts?.schedule?.delaySeconds
            ? { delaySeconds: opts.schedule.delaySeconds }
            : undefined,
        );
        logger.info(
          {
            queue: this.options.cloudflareBinding,
            ...opts?.logContext,
          },
          "Job queued to Cloudflare Queue",
        );
        return;
      }

      const bullQueue = await this.options.getBullQueue();
      const jobOptions: BullJobOptions = {};
      if (opts?.jobId) jobOptions.jobId = opts.jobId;
      if (opts?.schedule?.delaySeconds) {
        jobOptions.delay = opts.schedule.delaySeconds * 1000;
      }
      if (opts?.schedule?.cron) {
        jobOptions.repeat = {
          pattern: opts.schedule.cron,
        };
        if (opts.schedule.timezone) {
          jobOptions.repeat.tz = opts.schedule.timezone;
        }
        if (opts.schedule.startAt) {
          jobOptions.repeat.startDate = opts.schedule.startAt;
        }
        if (opts.schedule.endAt) {
          jobOptions.repeat.endDate = opts.schedule.endAt;
        }
        if (opts.schedule.limit) {
          jobOptions.repeat.limit = opts.schedule.limit;
        }
        if (opts.schedule.runImmediately) {
          jobOptions.repeat.immediately = true;
        }
        if (opts.schedule.key) {
          jobOptions.repeat.key = opts.schedule.key;
        }
      }

      await bullQueue.add(
        name,
        payload,
        Object.keys(jobOptions).length ? jobOptions : undefined,
      );
      logger.info(
        {
          queue: this.options.bullQueueName,
          jobId: opts?.jobId,
          ...opts?.logContext,
        },
        "Job queued to BullMQ",
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      logger.error(
        {
          queue: this.options.bullQueueName,
          error: errorMsg,
          stack: error instanceof Error ? error.stack : undefined,
          ...opts?.logContext,
        },
        "Failed to queue job",
      );
      throw ErrorResponses.queueError(errorMsg);
    }
  }
}
