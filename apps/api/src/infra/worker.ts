import { Worker, type Job } from "bullmq";
import { logger } from "../libs/logger";
import { runWithContext } from "../libs/context";
import { processEmail } from "./processor";
import { processTaskQueueJob } from "./task-processor";
import type { EmailSendJob } from "../modules/email/schema";
import type { TaskQueueJob } from "../modules/tasks/schema";
import { EMAIL_QUEUE_NAME, TASK_QUEUE_NAME } from "../libs/queue-names";
import { getEmailQueueEvents, getTaskQueueEvents } from "../libs/queue";
import { getBullMqConnectionOptions } from "../libs/redis";
import { AuthRepository } from "../modules/auth/repository";
import { closeDatabase } from "../db/client";
import { env } from "../config/env";

type TenantJobData = {
  tenantId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
  requestId?: string | null;
};

/** Run a job inside a logging context carrying its queue, job and tenant ids. */
function inJobContext<T extends TenantJobData, R>(
  queue: string,
  job: Job<T>,
  fn: () => Promise<R>,
): Promise<R> {
  return runWithContext(
    {
      queue,
      jobId: job.id,
      requestId: job.data.requestId ?? undefined,
      tenantId: job.data.tenantId ?? undefined,
      userId: job.data.userId ?? undefined,
      apiKeyId: job.data.apiKeyId ?? undefined,
    },
    async () => {
      const startedAt = performance.now();
      logger.debug({ attempt: job.attemptsMade + 1 }, "Job started");
      try {
        const result = await fn();
        logger.info({ durationMs: Math.round(performance.now() - startedAt) }, "Job completed");
        return result;
      } catch (error) {
        logger.warn(
          { err: error, attempt: job.attemptsMade + 1, durationMs: Math.round(performance.now() - startedAt) },
          "Job attempt failed",
        );
        throw error;
      }
    },
  );
}

function recordFailure(queue: string, job: Job<TenantJobData> | undefined, err: Error, extra: Record<string, unknown>) {
  runWithContext(
    { queue, jobId: job?.id, tenantId: job?.data?.tenantId ?? undefined, requestId: job?.data?.requestId ?? undefined },
    () => {
      logger.error({ err, attempts: job?.attemptsMade }, "Job permanently failed");
      if (!env.LOG_TO_DATABASE) return;
      void AuthRepository.safe(
        AuthRepository.recordLog({
          level: "error",
          message: `${queue === "email" ? "Email" : "Task"} job failed: ${err.message}`,
          tenantId: job?.data?.tenantId ?? null,
          userId: job?.data?.userId ?? null,
          requestId: job?.data?.requestId ?? null,
          metadata: { jobId: job?.id, queue, attempts: job?.attemptsMade, ...extra, stack: err.stack },
        }),
        undefined,
      );
    },
  );
}

getEmailQueueEvents();
getTaskQueueEvents();

const emailRatePerSecond = env.EMAIL_RATE_LIMIT_PER_SECOND;

const emailWorker = new Worker<EmailSendJob>(
  EMAIL_QUEUE_NAME,
  (job) => inJobContext("email", job, () => processEmail(job.data, job.id)),
  {
    connection: getBullMqConnectionOptions(),
    concurrency: emailRatePerSecond,
    limiter: { max: emailRatePerSecond, duration: 1000 },
  },
);

const taskWorker = new Worker<TaskQueueJob>(
  TASK_QUEUE_NAME,
  (job) => inJobContext("task", job, () => processTaskQueueJob(job.data, job.id)),
  { connection: getBullMqConnectionOptions(), concurrency: 5 },
);

emailWorker.on("error", (err) => logger.error({ err, queue: "email" }, "Email worker error"));
taskWorker.on("error", (err) => logger.error({ err, queue: "task" }, "Task worker error"));

emailWorker.on("failed", (job, err) => {
  // Only log once retries are exhausted (or the error was unrecoverable).
  if (job && job.attemptsMade < (job.opts.attempts ?? 1) && err.name !== "UnrecoverableError") return;
  recordFailure("email", job, err, { to: job?.data?.to, subject: job?.data?.subject });
});

taskWorker.on("failed", (job, err) => {
  if (job && job.attemptsMade < (job.opts.attempts ?? 1) && err.name !== "UnrecoverableError") return;
  recordFailure("task", job, err, { kind: job?.data?.kind, taskName: job?.data?.name });
});

logger.info({ emailConcurrency: emailRatePerSecond }, "Queue workers started");

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down workers; waiting for active jobs");
  try {
    await Promise.all([emailWorker.close(), taskWorker.close()]);
    await closeDatabase();
  } catch (error) {
    logger.error({ err: error }, "Error during worker shutdown");
  } finally {
    process.exit(0);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (reason) => logger.error({ err: reason }, "Unhandled promise rejection"));
