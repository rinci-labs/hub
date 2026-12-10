import { DEFAULT_TENANT_ID } from "../db/schema";
import { logger } from "../libs/logger";
import { toBullId, type BullSchedulerRepeatOptions } from "../libs/queue-publisher";
import type { TaskQueueJob } from "../modules/tasks/schema";
import { buildScheduleJobId } from "../modules/tasks/service";

/**
 * BullMQ 6 dropped legacy repeatable jobs (BullMQ 5 `repeat` option): it runs
 * the job that is already queued once more and then stops scheduling it (or,
 * for custom `repeat.key`s, turns it into a scheduler named after the bare
 * key, which then fires next to the tenant-scoped scheduler new requests
 * create). This converts each legacy cron task into the Job Scheduler the
 * current code would create for it (default tenant, id from
 * buildScheduleJobId) and removes the legacy entry. Safe to run repeatedly.
 *
 * See https://docs.bullmq.io/guide/migrations/migrate-from-v5-to-v6
 */

type LegacyRepeatOpts = {
  pattern?: string;
  tz?: string;
  startDate?: string | number;
  endDate?: string | number;
  limit?: number;
};

export interface LegacyJob {
  id?: string;
  name: string;
  data: TaskQueueJob;
  repeatJobKey?: string;
  opts: { repeat?: LegacyRepeatOpts };
}

export interface ScheduleMigrationQueue {
  getDelayed(): Promise<LegacyJob[]>;
  getJobScheduler(id: string): Promise<unknown>;
  upsertJobScheduler(
    id: string,
    repeat: BullSchedulerRepeatOptions,
    template: { name: string; data: TaskQueueJob },
  ): Promise<unknown>;
  removeJobScheduler(id: string): Promise<boolean>;
  remove(jobId: string): Promise<number>;
  /** Drop a legacy key from the queue's `repeat` sorted set. */
  removeLegacyRepeatKey(key: string): Promise<void>;
}

function isNewSchedulerId(key: string): boolean {
  return key.startsWith("cron_");
}

function toIso(value: string | number | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  const date = new Date(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export async function migrateLegacyTaskSchedules(queue: ScheduleMigrationQueue): Promise<number> {
  const delayed = await queue.getDelayed();
  const handled = new Set<string>();
  let migrated = 0;

  for (const job of delayed) {
    const key = job.repeatJobKey;
    const pattern = job.opts.repeat?.pattern ?? job.data.schedule?.cron;
    if (!key || isNewSchedulerId(key) || !pattern || handled.has(key)) continue;
    handled.add(key);

    const data: TaskQueueJob = { ...job.data, tenantId: job.data.tenantId ?? DEFAULT_TENANT_ID };
    const target =
      data.kind === "webhook" ? data.webhook.url : data.kind === "telegram" ? data.payload.url : undefined;
    if (!target || !data.schedule) {
      logger.warn({ key }, "Legacy repeatable job has no recognizable task payload; leaving it");
      continue;
    }

    const schedulerId = await buildScheduleJobId({
      tenantId: data.tenantId as string,
      kind: data.kind,
      name: data.name,
      schedule: { ...data.schedule, cron: pattern },
      payload: data.payload,
      target,
    });
    if (!schedulerId) continue;

    const repeat: BullSchedulerRepeatOptions = { pattern };
    const tz = job.opts.repeat?.tz ?? data.schedule.timezone;
    if (tz) repeat.tz = tz;
    const startDate = toIso(job.opts.repeat?.startDate);
    const endDate = toIso(job.opts.repeat?.endDate);
    if (startDate) repeat.startDate = startDate;
    if (endDate) repeat.endDate = endDate;
    if (job.opts.repeat?.limit) repeat.limit = job.opts.repeat.limit;

    await queue.upsertJobScheduler(toBullId(schedulerId), repeat, { name: job.name, data });

    // Remove every trace of the legacy entry so it neither stops silently nor fires twice.
    if (job.id) await queue.remove(job.id);
    if (await queue.getJobScheduler(key)) await queue.removeJobScheduler(key);
    await queue.removeLegacyRepeatKey(key);

    migrated++;
    logger.info({ legacyKey: key, schedulerId: toBullId(schedulerId) }, "Migrated legacy repeatable task");
  }

  return migrated;
}
