import { and, desc, eq, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { workflowRuns, workflows, type WorkflowSchedule } from "../../db/schema";
import { publishTenantEvent } from "../../libs/events";
import type { RunRecord, RunStore } from "./engine";
import type { RunStatus, StepState } from "./types";

export type DbWorkflow = typeof workflows.$inferSelect;
export type DbWorkflowRun = typeof workflowRuns.$inferSelect;

/** Tell open dashboards that a run changed (fire and forget). */
function signalRun(row: { id: string; tenantId: string; userId: string | null } | undefined, status?: string): void {
  if (!row) return;
  publishTenantEvent({ type: "workflow", tenantId: row.tenantId, userId: row.userId, id: row.id, status });
}

function requireDb() {
  const db = getDatabase();
  if (!db) throw new Error("Database is not configured");
  return db;
}

/** Workflows and their runs. Every read takes the tenant id. */
export const WorkflowRepository = {
  async list(tenantId: string): Promise<DbWorkflow[]> {
    return requireDb().select().from(workflows).where(eq(workflows.tenantId, tenantId)).orderBy(workflows.name);
  },

  async find(tenantId: string, id: string): Promise<DbWorkflow | null> {
    const [row] = await requireDb()
      .select()
      .from(workflows)
      .where(and(eq(workflows.tenantId, tenantId), eq(workflows.id, id)))
      .limit(1);
    return row ?? null;
  },

  async create(input: {
    tenantId: string;
    name: string;
    description: string | null;
    definition: Record<string, unknown>;
    enabled: boolean;
    schedule: WorkflowSchedule | null;
    createdBy: string | null;
  }): Promise<DbWorkflow> {
    const [row] = await requireDb().insert(workflows).values(input).returning();
    if (!row) throw new Error("Workflow insert returned no row");
    return row;
  },

  async update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<DbWorkflow, "name" | "description" | "definition" | "enabled" | "schedule">>,
  ): Promise<DbWorkflow | null> {
    const [row] = await requireDb()
      .update(workflows)
      .set({
        ...patch,
        updatedAt: new Date(),
        ...(patch.definition ? { version: sql`${workflows.version} + 1` } : {}),
      })
      .where(and(eq(workflows.tenantId, tenantId), eq(workflows.id, id)))
      .returning();
    return row ?? null;
  },

  async remove(tenantId: string, id: string): Promise<boolean> {
    const rows = await requireDb()
      .delete(workflows)
      .where(and(eq(workflows.tenantId, tenantId), eq(workflows.id, id)))
      .returning({ id: workflows.id });
    return rows.length > 0;
  },

  async createRun(input: {
    tenantId: string;
    workflow: DbWorkflow;
    input: Record<string, unknown>;
    trigger: string;
    requestId: string | null;
    userId: string | null;
  }): Promise<DbWorkflowRun> {
    const [row] = await requireDb()
      .insert(workflowRuns)
      .values({
        tenantId: input.tenantId,
        workflowId: input.workflow.id,
        workflowVersion: input.workflow.version,
        definition: input.workflow.definition,
        input: input.input,
        trigger: input.trigger,
        requestId: input.requestId,
        userId: input.userId,
      })
      .returning();
    if (!row) throw new Error("Workflow run insert returned no row");
    signalRun(row, row.status);
    return row;
  },

  async findRun(tenantId: string, runId: string): Promise<DbWorkflowRun | null> {
    const [row] = await requireDb()
      .select()
      .from(workflowRuns)
      .where(and(eq(workflowRuns.tenantId, tenantId), eq(workflowRuns.id, runId)))
      .limit(1);
    return row ?? null;
  },

  async listRuns(tenantId: string, workflowId: string | null, limit: number): Promise<DbWorkflowRun[]> {
    return requireDb()
      .select()
      .from(workflowRuns)
      .where(
        workflowId
          ? and(eq(workflowRuns.tenantId, tenantId), eq(workflowRuns.workflowId, workflowId))
          : eq(workflowRuns.tenantId, tenantId),
      )
      .orderBy(desc(workflowRuns.createdAt))
      .limit(limit);
  },

  /** Cancel a run that has not finished. Returns false if it already finished. */
  async cancelRun(tenantId: string, runId: string): Promise<boolean> {
    const rows = await requireDb()
      .update(workflowRuns)
      .set({ status: "cancelled", finishedAt: new Date(), error: "Run cancelled" })
      .where(
        and(
          eq(workflowRuns.tenantId, tenantId),
          eq(workflowRuns.id, runId),
          sql`${workflowRuns.status} in ('queued', 'running')`,
        ),
      )
      .returning({ id: workflowRuns.id, tenantId: workflowRuns.tenantId, userId: workflowRuns.userId });
    signalRun(rows[0], "cancelled");
    return rows.length > 0;
  },
};

/** Postgres-backed store for the engine (worker side, no tenant filter: run ids come from the queue). */
export const postgresRunStore: RunStore = {
  async load(runId: string): Promise<RunRecord | null> {
    const [row] = await requireDb().select().from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1);
    if (!row) return null;
    return {
      id: row.id,
      workflowId: row.workflowId,
      tenantId: row.tenantId,
      trigger: row.trigger,
      status: row.status,
      definition: row.definition,
      input: row.input,
      steps: row.steps as Record<string, StepState>,
      startedAt: row.startedAt,
    };
  },

  async markRunning(runId: string): Promise<Date> {
    const [row] = await requireDb()
      .update(workflowRuns)
      .set({ status: "running", startedAt: sql`coalesce(${workflowRuns.startedAt}, now())` })
      .where(and(eq(workflowRuns.id, runId), sql`${workflowRuns.status} in ('queued', 'running')`))
      .returning({
        startedAt: workflowRuns.startedAt,
        id: workflowRuns.id,
        tenantId: workflowRuns.tenantId,
        userId: workflowRuns.userId,
      });
    signalRun(row, "running");
    return row?.startedAt ?? new Date();
  },

  async saveStep(runId: string, stepId: string, state: StepState): Promise<void> {
    // Merge one key so parallel steps never overwrite each other's state.
    const [row] = await requireDb()
      .update(workflowRuns)
      .set({ steps: sql`${workflowRuns.steps} || jsonb_build_object(${stepId}::text, ${JSON.stringify(state)}::jsonb)` })
      .where(eq(workflowRuns.id, runId))
      .returning({ id: workflowRuns.id, tenantId: workflowRuns.tenantId, userId: workflowRuns.userId });
    signalRun(row);
  },

  async status(runId: string): Promise<RunStatus | null> {
    const [row] = await requireDb()
      .select({ status: workflowRuns.status })
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    return row?.status ?? null;
  },

  async finish(runId: string, status: RunStatus, output: unknown, error: string | null): Promise<void> {
    const [row] = await requireDb()
      .update(workflowRuns)
      .set({
        status,
        output: output === undefined ? null : (output as never),
        error,
        finishedAt: new Date(),
      })
      // A cancelled run stays cancelled even if its last step finishes afterwards.
      .where(
        status === "cancelled"
          ? eq(workflowRuns.id, runId)
          : and(eq(workflowRuns.id, runId), sql`${workflowRuns.status} <> 'cancelled'`),
      )
      .returning({ id: workflowRuns.id, tenantId: workflowRuns.tenantId, userId: workflowRuns.userId });
    signalRun(row, status);
  },
};
