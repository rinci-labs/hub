import { Queue, QueueEvents } from "bullmq";
import { logger } from "./logger";
import { getBullMqConnectionOptions } from "./redis";

// BullMQ is only supported in Bun/Node environments.
// We lazily initialize these to avoid top-level issues in Cloudflare Workers.
let _emailQueue: Queue | undefined;
let _emailQueueEvents: QueueEvents | undefined;

const connection = getBullMqConnectionOptions();

export const getEmailQueue = () => {
  if (!_emailQueue) {
    _emailQueue = new Queue("email", {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: true,
        removeOnFail: { age: 24 * 3600 },
      },
    });
  }
  return _emailQueue;
};

export const getEmailQueueEvents = () => {
  if (!_emailQueueEvents) {
    _emailQueueEvents = new QueueEvents("email", { connection });

    _emailQueueEvents.on("added", ({ jobId }) =>
      logger.info({ jobId, queue: "email" }, "Job added"),
    );
    _emailQueueEvents.on("active", ({ jobId }) =>
      logger.info({ jobId, queue: "email" }, "Job started"),
    );
    _emailQueueEvents.on("completed", ({ jobId }) =>
      logger.info({ jobId, queue: "email" }, "Job completed"),
    );
    _emailQueueEvents.on("failed", ({ jobId, failedReason }) =>
      logger.error({ jobId, queue: "email", reason: failedReason }, "Job failed"),
    );
  }
  return _emailQueueEvents;
};
