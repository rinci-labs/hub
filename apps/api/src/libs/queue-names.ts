// Braces keep each queue's keys in one Redis Cluster hash slot.
export const EMAIL_QUEUE_NAME = "{email}";
export const TASK_QUEUE_NAME = "{task}";
export const WORKFLOW_QUEUE_NAME = "{workflow}";

/** Short label used in logs and job context for a queue name. */
export function queueLabel(name: string): string {
  return name.replace(/[{}]/g, "");
}
