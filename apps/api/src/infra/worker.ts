import { Worker } from "bullmq";
import { logger } from "../libs/logger";
import { processEmail } from "./processor";
import { processTaskQueueJob } from "./task-processor";
import type { EmailSendJob } from "../modules/email/schema";
import type { TaskQueueJob } from "../modules/tasks/schema";
import { EMAIL_QUEUE_NAME, TASK_QUEUE_NAME } from "../libs/queue-names";
import {
  getEmailQueueEvents,
  getTaskQueueEvents,
} from "../libs/queue";
import { getBullMqConnectionOptions } from "../libs/redis";
import { AuthRepository } from "../modules/auth/repository";
import { env } from "../config/env";

// Initialize BullMQ queue events logging
getEmailQueueEvents();
getTaskQueueEvents();

const emailRatePerSecond = env.EMAIL_RATE_LIMIT_PER_SECOND;

const emailWorker = new Worker<EmailSendJob>(
  EMAIL_QUEUE_NAME,
  (job) => processEmail(job.data, job.id),
  {
    connection: getBullMqConnectionOptions(),
    concurrency: emailRatePerSecond,
    limiter: {
      max: emailRatePerSecond,
      duration: 1000,
    },
  },
);

const taskWorker = new Worker<TaskQueueJob>(
  TASK_QUEUE_NAME,
  (job) => processTaskQueueJob(job.data, job.id),
  {
    connection: getBullMqConnectionOptions(),
    concurrency: 5,
  },
);

emailWorker.on("error", (err) => logger.error(err, "Email worker error"));
taskWorker.on("error", (err) => logger.error(err, "Task worker error"));

emailWorker.on("failed", (job, err) => {
  logger.error({ jobId: job?.id, err }, "Job permanently failed");
  void AuthRepository.safe(
    AuthRepository.recordLog({
      level: "error",
      message: `Email job failed: ${err.message}`,
      metadata: {
        jobId: job?.id,
        to: job?.data?.to,
        subject: job?.data?.subject,
        stack: err.stack,
      },
    }),
    undefined,
  );
});

taskWorker.on("failed", (job, err) => {
  logger.error({ jobId: job?.id, err }, "Task job permanently failed");
  void AuthRepository.safe(
    AuthRepository.recordLog({
      level: "error",
      message: `Task job failed: ${err.message}`,
      metadata: {
        jobId: job?.id,
        kind: job?.data?.kind,
        stack: err.stack,
      },
    }),
    undefined,
  );
});

logger.info("Queue workers started (Bun/Node Mode)");
