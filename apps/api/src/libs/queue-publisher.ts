import { ErrorResponses } from "./errors";
import { logger } from "./logger";
import type { TaskSchedule } from "../modules/tasks/schema";

export type BullJobOptions = {
  jobId?: string;
  delay?: number;
};

export type BullSchedulerRepeatOptions = {
  pattern: string;
  tz?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  immediately?: boolean;
};

export type BullQueueLike<T> = {
  add: (name: string, data: T, opts?: BullJobOptions) => Promise<unknown>;
  upsertJobScheduler: (
    schedulerId: string,
    repeat: BullSchedulerRepeatOptions,
    template: { name: string; data: T },
  ) => Promise<unknown>;
};

type QueuePublisherOptions<T> = {
  bullQueueName: string;
  getBullQueue: () => Promise<BullQueueLike<T>>;
};

/**
 * BullMQ job and scheduler ids must not contain ":" (it is the Redis key
 * separator BullMQ uses internally).
 */
export function toBullId(value: string): string {
  return value.replaceAll(":", "_");
}

export function toSchedulerRepeat(schedule: TaskSchedule & { cron: string }): BullSchedulerRepeatOptions {
  const repeat: BullSchedulerRepeatOptions = { pattern: schedule.cron };
  if (schedule.timezone) repeat.tz = schedule.timezone;
  if (schedule.startAt) repeat.startDate = schedule.startAt;
  if (schedule.endAt) repeat.endDate = schedule.endAt;
  if (schedule.limit) repeat.limit = schedule.limit;
  if (schedule.runImmediately) repeat.immediately = true;
  return repeat;
}

export class QueuePublisher<T> {
  constructor(private readonly options: QueuePublisherOptions<T>) {}

  /**
   * Queue a one-off job, a delayed job, or (when `schedule.cron` is set) upsert
   * a BullMQ Job Scheduler. BullMQ 6 removed legacy repeatable jobs; schedulers
   * are idempotent by id, so re-sending the same task updates it in place.
   */
  async enqueue(
    name: string,
    payload: T,
    opts?: {
      jobId?: string;
      schedule?: TaskSchedule;
      logContext?: Record<string, unknown>;
    },
  ): Promise<void> {
    const log = logger.child({ queue: this.options.bullQueueName, ...opts?.logContext });

    try {
      const bullQueue = await this.options.getBullQueue();
      const schedule = opts?.schedule;

      if (schedule?.cron) {
        const schedulerId = toBullId(opts?.jobId ?? `${name}-${schedule.key ?? schedule.cron}`);
        await bullQueue.upsertJobScheduler(
          schedulerId,
          toSchedulerRepeat(schedule as TaskSchedule & { cron: string }),
          { name, data: payload },
        );
        log.info({ schedulerId, cron: schedule.cron }, "Job scheduler upserted");
        return;
      }

      const jobOptions: BullJobOptions = {};
      if (opts?.jobId) jobOptions.jobId = toBullId(opts.jobId);
      if (schedule?.delaySeconds) jobOptions.delay = schedule.delaySeconds * 1000;

      await bullQueue.add(name, payload, Object.keys(jobOptions).length ? jobOptions : undefined);
      log.info({ jobId: jobOptions.jobId, delayMs: jobOptions.delay }, "Job queued");
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      log.error({ err: error }, "Failed to queue job");
      throw ErrorResponses.queueError(errorMsg);
    }
  }
}
