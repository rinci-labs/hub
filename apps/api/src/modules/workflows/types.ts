/** Jobs on the workflow queue. */
export type WorkflowQueueJob =
  | {
      kind: "run";
      runId: string;
      tenantId: string;
      requestId?: string | null;
      userId?: string | null;
    }
  | {
      /** Fired by a workflow's cron schedule; the run row is created when it fires. */
      kind: "scheduled";
      workflowId: string;
      tenantId: string;
      requestId?: string | null;
      userId?: string | null;
    };

export type StepStatus = "pending" | "running" | "succeeded" | "failed" | "skipped";

export interface StepState {
  status: StepStatus;
  output?: unknown;
  error?: string;
  attempts?: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
}

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
