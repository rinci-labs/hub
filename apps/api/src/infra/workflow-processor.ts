import { UnrecoverableError } from "bullmq";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import { setContext } from "../libs/context";
import { TenantRepository } from "../modules/tenants/repository";
import { UsageMeter } from "../modules/usage/meter";
import { executeRun } from "../modules/workflows/engine";
import { WorkflowRepository, postgresRunStore } from "../modules/workflows/repository";
import { createStepExecutors } from "../modules/workflows/steps";
import type { WorkflowQueueJob } from "../modules/workflows/types";

/** Turn a scheduler firing into a run row; returns null when the workflow is gone or off. */
async function createScheduledRun(job: Extract<WorkflowQueueJob, { kind: "scheduled" }>) {
  const workflow = await WorkflowRepository.find(job.tenantId, job.workflowId);
  if (!workflow || !workflow.enabled) {
    logger.info({ workflowId: job.workflowId }, "Scheduled workflow is missing or disabled; skipping");
    return null;
  }
  return WorkflowRepository.createRun({
    tenantId: job.tenantId,
    workflow,
    input: workflow.schedule?.input ?? {},
    trigger: "schedule",
    requestId: null,
    userId: workflow.createdBy,
  });
}

export async function processWorkflowJob(job: WorkflowQueueJob): Promise<string> {
  const tenant = await TenantRepository.findByIdOrSlug(job.tenantId);
  if (!tenant) throw new UnrecoverableError(`Tenant ${job.tenantId} not found`);
  if (tenant.status !== "active") throw new UnrecoverableError(`Tenant ${tenant.slug} is suspended`);

  let runId: string;
  let userId = job.userId ?? null;
  if (job.kind === "scheduled") {
    const run = await createScheduledRun(job);
    if (!run) return "skipped";
    runId = run.id;
    userId = run.userId;
  } else {
    runId = job.runId;
  }
  setContext({ runId, userId: userId ?? undefined });

  return executeRun(runId, {
    store: postgresRunStore,
    executors: createStepExecutors({
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, settings: tenant.settings },
      userId,
      requestId: job.requestId ?? null,
    }),
    maxRunMs: env.WORKFLOW_MAX_RUN_MS,
    onFinished: (run, status, durationMs) =>
      UsageMeter.record({
        tenantId: tenant.id,
        kind: "workflow",
        provider: "workflow",
        units: 1,
        success: status === "succeeded",
        durationMs,
        refId: run.id,
        userId,
        requestId: job.requestId ?? null,
        metadata: { workflowId: run.workflowId, status, trigger: run.trigger },
      }),
  });
}
