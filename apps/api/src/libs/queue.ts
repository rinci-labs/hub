import { Queue, QueueEvents } from "bullmq";
import { logger } from "./logger";
import { getBullMqConnectionOptions } from "./redis";
import { EMAIL_QUEUE_NAME, TASK_QUEUE_NAME, WORKFLOW_QUEUE_NAME, queueLabel } from "./queue-names";
import type { TaskQueueJob } from "../modules/tasks/schema";
import type { WorkflowQueueJob } from "../modules/workflows/types";

const connection = getBullMqConnectionOptions();
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 1000 },
  removeOnComplete: { count: 100 },
  removeOnFail: { age: 24 * 3600, count: 500 },
};

// One Queue / QueueEvents per name, shared by every module (email, tasks, workflows).
const queues = new Map<string, Queue>();
const queueEvents = new Map<string, QueueEvents>();

function attachQueueEvents(queueName: string, events: QueueEvents) {
  // Workers log job outcomes with full tenant context; these are cluster-wide
  // queue signals, so keep them at debug to avoid duplicate lines.
  const queue = queueLabel(queueName);
  events.on("added", ({ jobId }) => logger.debug({ jobId, queue }, "Queue event: added"));
  events.on("active", ({ jobId }) => logger.debug({ jobId, queue }, "Queue event: active"));
  events.on("completed", ({ jobId }) => logger.debug({ jobId, queue }, "Queue event: completed"));
  events.on("failed", ({ jobId, failedReason }) =>
    logger.debug({ jobId, queue, reason: failedReason }, "Queue event: failed"),
  );
  events.on("error", (err) => logger.error({ err, queue }, "Queue events connection error"));
}

export function getQueue<T = unknown>(name: string): Queue<T> {
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, { connection, defaultJobOptions });
    queues.set(name, queue);
  }
  return queue as unknown as Queue<T>;
}

export function getQueueEvents(name: string): QueueEvents {
  let events = queueEvents.get(name);
  if (!events) {
    events = new QueueEvents(name, { connection });
    attachQueueEvents(name, events);
    queueEvents.set(name, events);
  }
  return events;
}

/** Close every queue and event stream opened in this process. */
export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    ...[...queues.values()].map((queue) => queue.close()),
    ...[...queueEvents.values()].map((events) => events.close()),
  ]);
  queues.clear();
  queueEvents.clear();
}

export const getEmailQueue = () => getQueue(EMAIL_QUEUE_NAME);
export const getEmailQueueEvents = () => getQueueEvents(EMAIL_QUEUE_NAME);
export const getTaskQueue = () => getQueue<TaskQueueJob>(TASK_QUEUE_NAME);
export const getTaskQueueEvents = () => getQueueEvents(TASK_QUEUE_NAME);
export const getWorkflowQueue = () => getQueue<WorkflowQueueJob>(WORKFLOW_QUEUE_NAME);
export const getWorkflowQueueEvents = () => getQueueEvents(WORKFLOW_QUEUE_NAME);
