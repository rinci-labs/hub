import { Worker } from "bullmq";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import { processEmail } from "./processor";
import type { EmailModel } from "../modules/email/schema";
import { getEmailQueueEvents } from "../libs/queue";

// Initialize BullMQ queue events logging
getEmailQueueEvents();

// BullMQ worker — for Bun/Node deployments
const worker = new Worker<EmailModel["sendBody"]>(
  "email",
  (job) => processEmail(job.data, job.id),
  {
    connection: { url: env.REDIS_URL },
    concurrency: 5,
  }
);

worker.on("error", (err) => logger.error(err, "Worker error"));
worker.on("failed", (job, err) =>
  logger.error({ jobId: job?.id, err }, "Job permanently failed")
);

logger.info("Email worker started (Bun/Node Mode)");
