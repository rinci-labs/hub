import type { WorkflowSchedule } from "../../db/schema";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { requireScopeOrTenantAdmin, requireTenant, requireTenantRole } from "../tenants/policy";
import { validateDefinition } from "./definition";
import { WorkflowRepository, type DbWorkflow, type DbWorkflowRun } from "./repository";
import type { WorkflowModel } from "./schema";
import type { StepState, WorkflowQueueJob } from "./types";

const WAIT_POLL_MS = 300;

export function schedulerId(workflowId: string): string {
  return `wf_${workflowId}`;
}

export function runJobId(runId: string): string {
  return `run_${runId}`;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function toWorkflowResponse(row: DbWorkflow): WorkflowModel["workflow"] {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    definition: row.definition,
    enabled: row.enabled,
    schedule: row.schedule ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toRunResponse(row: DbWorkflowRun): WorkflowModel["run"] {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowVersion: row.workflowVersion,
    status: row.status,
    trigger: row.trigger,
    input: row.input,
    steps: row.steps as Record<string, StepState>,
    output: row.output ?? null,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  };
}

function assertValid(definition: Record<string, unknown>): void {
  const result = validateDefinition(definition);
  if (!result.ok) throw ErrorResponses.validationError(`Invalid workflow definition: ${result.errors.join("; ")}`);
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "23505") return true;
    current = record.cause;
  }
  return false;
}

async function queue() {
  const { getWorkflowQueue } = await import("../../libs/queue");
  return getWorkflowQueue();
}

/** Keep the BullMQ scheduler in step with the workflow's schedule and enabled flag. */
async function syncSchedule(workflow: DbWorkflow): Promise<void> {
  const workflowQueue = await queue();
  const id = schedulerId(workflow.id);
  if (!workflow.schedule || !workflow.enabled) {
    await workflowQueue.removeJobScheduler(id);
    return;
  }
  const schedule: WorkflowSchedule = workflow.schedule;
  try {
    await workflowQueue.upsertJobScheduler(
      id,
      { pattern: schedule.cron, ...(schedule.timezone ? { tz: schedule.timezone } : {}) },
      {
        name: "scheduled",
        data: { kind: "scheduled", workflowId: workflow.id, tenantId: workflow.tenantId } satisfies WorkflowQueueJob,
      },
    );
  } catch (error) {
    throw ErrorResponses.validationError(
      `Invalid schedule: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function audit(auth: AuthContext, tenantId: string, action: string, metadata: Record<string, unknown>) {
  logger.info({ tenantId, action, ...metadata }, "Workflow change");
  await AuthRepository.safe(
    AuthRepository.recordLog({ level: "info", message: `workflow.${action}`, tenantId, userId: auth.user.id, metadata }),
    undefined,
  );
}

export const WorkflowService = {
  validate(definition: Record<string, unknown>) {
    const result = validateDefinition(definition);
    return { ok: result.ok, errors: result.errors, order: result.order };
  },

  async list(auth: AuthContext): Promise<WorkflowModel["workflow"][]> {
    const tenant = requireTenant(auth);
    return (await WorkflowRepository.list(tenant.id)).map(toWorkflowResponse);
  },

  async get(auth: AuthContext, id: string): Promise<WorkflowModel["workflow"]> {
    const tenant = requireTenant(auth);
    const row = await WorkflowRepository.find(tenant.id, id);
    if (!row) throw ErrorResponses.notFound("Workflow");
    return toWorkflowResponse(row);
  },

  async create(auth: AuthContext, input: WorkflowModel["createBody"]): Promise<WorkflowModel["workflow"]> {
    const tenant = requireTenantRole(auth, "admin");
    assertValid(input.definition);
    let row: DbWorkflow;
    try {
      row = await WorkflowRepository.create({
        tenantId: tenant.id,
        name: input.name,
        description: input.description ?? null,
        definition: input.definition,
        enabled: input.enabled,
        schedule: input.schedule ?? null,
        createdBy: auth.user.id || null,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A workflow named "${input.name}" already exists`);
      throw error;
    }
    try {
      await syncSchedule(row);
    } catch (error) {
      await WorkflowRepository.remove(tenant.id, row.id);
      throw error;
    }
    await audit(auth, tenant.id, "created", { workflowId: row.id, scheduled: Boolean(row.schedule) });
    return toWorkflowResponse(row);
  },

  async update(auth: AuthContext, id: string, input: WorkflowModel["updateBody"]): Promise<WorkflowModel["workflow"]> {
    const tenant = requireTenantRole(auth, "admin");
    if (input.definition) assertValid(input.definition);
    let row: DbWorkflow | null;
    try {
      row = await WorkflowRepository.update(tenant.id, id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.definition !== undefined ? { definition: input.definition } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A workflow named "${input.name}" already exists`);
      throw error;
    }
    if (!row) throw ErrorResponses.notFound("Workflow");
    if (input.schedule !== undefined || input.enabled !== undefined) await syncSchedule(row);
    await audit(auth, tenant.id, "updated", { workflowId: id, fields: Object.keys(input) });
    return toWorkflowResponse(row);
  },

  async remove(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    const row = await WorkflowRepository.find(tenant.id, id);
    if (!row) throw ErrorResponses.notFound("Workflow");
    await (await queue()).removeJobScheduler(schedulerId(id));
    await WorkflowRepository.remove(tenant.id, id);
    await audit(auth, tenant.id, "deleted", { workflowId: id });
  },

  async start(
    auth: AuthContext,
    id: string,
    input: WorkflowModel["runBody"],
    requestId?: string,
  ): Promise<WorkflowModel["run"]> {
    const tenant = requireScopeOrTenantAdmin(auth, "workflows:run");
    const workflow = await WorkflowRepository.find(tenant.id, id);
    if (!workflow) throw ErrorResponses.notFound("Workflow");
    if (!workflow.enabled) throw ErrorResponses.validationError("Workflow is disabled");

    const run = await WorkflowRepository.createRun({
      tenantId: tenant.id,
      workflow,
      input: input.input,
      trigger: "api",
      requestId: requestId ?? null,
      userId: auth.user.id || null,
    });
    try {
      await (await queue()).add(
        "run",
        { kind: "run", runId: run.id, tenantId: tenant.id, requestId: requestId ?? null, userId: auth.user.id || null },
        { jobId: runJobId(run.id) },
      );
    } catch (error) {
      await WorkflowRepository.cancelRun(tenant.id, run.id);
      throw ErrorResponses.queueError(error instanceof Error ? error.message : "Failed to queue workflow run");
    }
    logger.info({ workflowId: id, runId: run.id }, "Workflow run queued");

    if (input.waitMs <= 0) return toRunResponse(run);
    const deadline = Date.now() + input.waitMs;
    let latest: DbWorkflowRun = run;
    while (Date.now() < deadline) {
      await Bun.sleep(WAIT_POLL_MS);
      latest = (await WorkflowRepository.findRun(tenant.id, run.id)) ?? latest;
      if (["succeeded", "failed", "cancelled"].includes(latest.status)) break;
    }
    return toRunResponse(latest);
  },

  async getRun(auth: AuthContext, runId: string): Promise<WorkflowModel["run"]> {
    const tenant = requireTenant(auth);
    const run = await WorkflowRepository.findRun(tenant.id, runId);
    if (!run) throw ErrorResponses.notFound("Workflow run");
    return toRunResponse(run);
  },

  async listRuns(auth: AuthContext, workflowId: string | null, limit: number): Promise<WorkflowModel["run"][]> {
    const tenant = requireTenant(auth);
    return (await WorkflowRepository.listRuns(tenant.id, workflowId, limit)).map(toRunResponse);
  },

  async cancel(auth: AuthContext, runId: string): Promise<boolean> {
    const tenant = requireScopeOrTenantAdmin(auth, "workflows:run");
    const run = await WorkflowRepository.findRun(tenant.id, runId);
    if (!run) throw ErrorResponses.notFound("Workflow run");
    const cancelled = await WorkflowRepository.cancelRun(tenant.id, runId);
    if (cancelled) {
      // A queued job that hasn't started yet can simply be dropped.
      await (await queue()).remove(runJobId(runId)).catch(() => 0);
      await audit(auth, tenant.id, "run_cancelled", { runId });
    }
    return cancelled;
  },
};
