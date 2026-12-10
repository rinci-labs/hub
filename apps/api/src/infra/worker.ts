import { Worker, type Job, type Processor, type WorkerOptions } from "bullmq";
import { logger } from "../libs/logger";
import { runWithContext } from "../libs/context";
import { processEmail } from "./processor";
import { processTaskQueueJob } from "./task-processor";
import { processWorkflowJob } from "./workflow-processor";
import type { EmailSendJob } from "../modules/email/schema";
import type { TaskQueueJob } from "../modules/tasks/schema";
import type { WorkflowQueueJob } from "../modules/workflows/types";
import { EMAIL_QUEUE_NAME, TASK_QUEUE_NAME, WORKFLOW_QUEUE_NAME, queueLabel } from "../libs/queue-names";
import { closeQueues, getQueueEvents } from "../libs/queue";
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

/** One queue the worker consumes. Every channel (email, tasks, workflows) is declared the same way. */
interface QueueDefinition<T extends TenantJobData> {
  name: string;
  process: (job: Job<T>) => Promise<unknown>;
  options: Omit<WorkerOptions, "connection">;
  /** Fields copied into the permanent-failure log. */
  describe: (job: Job<T> | undefined) => Record<string, unknown>;
}

/** Run a job inside a logging context carrying its queue, job and tenant ids. */
function inJobContext<T extends TenantJobData, R>(queue: string, job: Job<T>, fn: () => Promise<R>): Promise<R> {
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
          message: `${queue} job failed: ${err.message}`,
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

const emailRatePerSecond = env.EMAIL_RATE_LIMIT_PER_SECOND;

const QUEUES = [
  {
    name: EMAIL_QUEUE_NAME,
    process: (job: Job<EmailSendJob>) => processEmail(job.data, job.id),
    options: { concurrency: emailRatePerSecond, limiter: { max: emailRatePerSecond, duration: 1000 } },
    describe: (job: Job<EmailSendJob> | undefined) => ({ to: job?.data?.to, subject: job?.data?.subject }),
  } satisfies QueueDefinition<EmailSendJob>,
  {
    name: TASK_QUEUE_NAME,
    process: (job: Job<TaskQueueJob>) => processTaskQueueJob(job.data, job.id),
    options: { concurrency: 5 },
    describe: (job: Job<TaskQueueJob> | undefined) => ({ kind: job?.data?.kind, taskName: job?.data?.name }),
  } satisfies QueueDefinition<TaskQueueJob>,
  {
    name: WORKFLOW_QUEUE_NAME,
    process: (job: Job<WorkflowQueueJob>) => processWorkflowJob(job.data),
    // Runs wait on providers most of the time, so long locks avoid false stalls.
    options: { concurrency: env.WORKFLOW_CONCURRENCY, lockDuration: 60_000 },
    describe: (job: Job<WorkflowQueueJob> | undefined) => ({
      kind: job?.data?.kind,
      runId: job?.data?.kind === "run" ? job.data.runId : undefined,
      workflowId: job?.data?.kind === "scheduled" ? job.data.workflowId : undefined,
    }),
  } satisfies QueueDefinition<WorkflowQueueJob>,
] as const;

function startWorker<T extends TenantJobData>(definition: QueueDefinition<T>): Worker<T> {
  const label = queueLabel(definition.name);
  getQueueEvents(definition.name);
  const processor: Processor<T> = (job) => inJobContext(label, job, () => definition.process(job));
  const worker = new Worker<T>(definition.name, processor, {
    connection: getBullMqConnectionOptions(),
    ...definition.options,
  });
  worker.on("error", (err) => logger.error({ err, queue: label }, "Worker error"));
  worker.on("failed", (job, err) => {
    // Only log once retries are exhausted (or the error was unrecoverable).
    if (job && job.attemptsMade < (job.opts.attempts ?? 1) && err.name !== "UnrecoverableError") return;
    recordFailure(label, job as Job<TenantJobData> | undefined, err, definition.describe(job));
  });
  return worker;
}

const workers = QUEUES.map((definition) => startWorker(definition as unknown as QueueDefinition<TenantJobData>));

logger.info(
  {
    queues: QUEUES.map((definition) => queueLabel(definition.name)),
    emailConcurrency: emailRatePerSecond,
    workflowConcurrency: env.WORKFLOW_CONCURRENCY,
  },
  "Queue workers started",
);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down workers; waiting for active jobs");
  try {
    await Promise.all(workers.map((worker) => worker.close()));
    await closeQueues();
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
