import { Worker } from "bullmq";
import { logger } from "../libs/logger";
import { processEmail } from "./processor";
import type { EmailModel } from "../modules/email/schema";
import { getEmailQueueEvents } from "../libs/queue";
import { getBullMqConnectionOptions } from "../libs/redis";
import { AuthRepository } from "../modules/auth/repository";

// Initialize BullMQ queue events logging
getEmailQueueEvents();

// BullMQ worker � for Bun/Node deployments
const worker = new Worker<EmailModel["sendBody"]>(
  "email",
  (job) => processEmail(job.data, job.id),
  {
    connection: getBullMqConnectionOptions(),
    concurrency: 5,
  },
);

worker.on("error", (err) => logger.error(err, "Worker error"));
worker.on("failed", (job, err) => {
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

logger.info("Email worker started (Bun/Node Mode)");
