import { Queue, QueueEvents } from "bullmq";
import { logger } from "./logger";
import { getBullMqConnectionOptions } from "./redis";
import type { TaskQueueJob } from "../modules/tasks/schema";

// BullMQ is only supported in Bun/Node environments.
// We lazily initialize these to avoid top-level issues in Cloudflare Workers.
let _emailQueue: Queue | undefined;
let _emailQueueEvents: QueueEvents | undefined;
let _taskQueue: Queue<TaskQueueJob> | undefined;
let _taskQueueEvents: QueueEvents | undefined;

const connection = getBullMqConnectionOptions();
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 1000 },
  removeOnComplete: true,
  removeOnFail: { age: 24 * 3600 },
};

function attachQueueEvents(queueName: string, queueEvents: QueueEvents) {
  queueEvents.on("added", ({ jobId }) =>
    logger.info({ jobId, queue: queueName }, "Job added"),
  );
  queueEvents.on("active", ({ jobId }) =>
    logger.info({ jobId, queue: queueName }, "Job started"),
  );
  queueEvents.on("completed", ({ jobId }) =>
    logger.info({ jobId, queue: queueName }, "Job completed"),
  );
  queueEvents.on("failed", ({ jobId, failedReason }) =>
    logger.error({ jobId, queue: queueName, reason: failedReason }, "Job failed"),
  );
}

export const getEmailQueue = () => {
  if (!_emailQueue) {
    _emailQueue = new Queue("email", {
      connection,
      defaultJobOptions,
    });
  }
  return _emailQueue;
};

export const getEmailQueueEvents = () => {
  if (!_emailQueueEvents) {
    _emailQueueEvents = new QueueEvents("email", { connection });
    attachQueueEvents("email", _emailQueueEvents);
  }
  return _emailQueueEvents;
};

export const getTaskQueue = () => {
  if (!_taskQueue) {
    _taskQueue = new Queue<TaskQueueJob>("task", {
      connection,
      defaultJobOptions,
    });
  }
  return _taskQueue;
};

export const getTaskQueueEvents = () => {
  if (!_taskQueueEvents) {
    _taskQueueEvents = new QueueEvents("task", { connection });
    attachQueueEvents("task", _taskQueueEvents);
  }
  return _taskQueueEvents;
};
