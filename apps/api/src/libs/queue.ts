import { Queue, QueueEvents } from "bullmq";
import { logger } from "./logger";
import { getBullMqConnectionOptions } from "./redis";
import { EMAIL_QUEUE_NAME, TASK_QUEUE_NAME } from "./queue-names";
import type { TaskQueueJob } from "../modules/tasks/schema";

let _emailQueue: Queue | undefined;
let _emailQueueEvents: QueueEvents | undefined;
let _taskQueue: Queue<TaskQueueJob> | undefined;
let _taskQueueEvents: QueueEvents | undefined;

const connection = getBullMqConnectionOptions();
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 1000 },
  removeOnComplete: { count: 100 },
  removeOnFail: { age: 24 * 3600, count: 500 },
};

function attachQueueEvents(queueName: string, queueEvents: QueueEvents) {
  // Workers log job outcomes with full tenant context; these are cluster-wide
  // queue signals, so keep them at debug to avoid duplicate lines.
  queueEvents.on("added", ({ jobId }) => logger.debug({ jobId, queue: queueName }, "Queue event: added"));
  queueEvents.on("active", ({ jobId }) => logger.debug({ jobId, queue: queueName }, "Queue event: active"));
  queueEvents.on("completed", ({ jobId }) =>
    logger.debug({ jobId, queue: queueName }, "Queue event: completed"),
  );
  queueEvents.on("failed", ({ jobId, failedReason }) =>
    logger.debug({ jobId, queue: queueName, reason: failedReason }, "Queue event: failed"),
  );
  queueEvents.on("error", (err) => logger.error({ err, queue: queueName }, "Queue events connection error"));
}

export const getEmailQueue = () => {
  if (!_emailQueue) {
    _emailQueue = new Queue(EMAIL_QUEUE_NAME, {
      connection,
      defaultJobOptions,
    });
  }
  return _emailQueue;
};

export const getEmailQueueEvents = () => {
  if (!_emailQueueEvents) {
    _emailQueueEvents = new QueueEvents(EMAIL_QUEUE_NAME, { connection });
    attachQueueEvents("email", _emailQueueEvents);
  }
  return _emailQueueEvents;
};

export const getTaskQueue = () => {
  if (!_taskQueue) {
    _taskQueue = new Queue<TaskQueueJob>(TASK_QUEUE_NAME, {
      connection,
      defaultJobOptions,
    });
  }
  return _taskQueue;
};

export const getTaskQueueEvents = () => {
  if (!_taskQueueEvents) {
    _taskQueueEvents = new QueueEvents(TASK_QUEUE_NAME, { connection });
    attachQueueEvents("task", _taskQueueEvents);
  }
  return _taskQueueEvents;
};
