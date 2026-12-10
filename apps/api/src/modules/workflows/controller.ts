import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { AuthManager } from "../auth/service";
import type { AuthContext } from "../auth/types";
import { WorkflowModel } from "./schema";
import { WorkflowService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  404: ErrorModel.notFound,
  409: ErrorModel.conflict,
  429: ErrorModel.badRequest,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["Workflows"];

/** Reading workflows and runs: dashboard users, or keys allowed to run workflows. */
function canRead(auth: AuthContext): void {
  if (auth.scopes.includes("workflows:run")) return;
  AuthManager.requireScope(auth, "user");
}

/**
 * Workflow orchestration: DAGs of llm / http / email / transform steps run on
 * the queue, on demand or on a cron schedule.
 */
export const workflowController = new Elysia({ prefix: "/workflows" })
  .use(authHub)
  .post(
    "/validate",
    ({ auth, body }) => {
      canRead(auth);
      return WorkflowService.validate(body.definition);
    },
    {
      auth: true,
      body: WorkflowModel.validateBody,
      response: { 200: WorkflowModel.validateResponse, ...errors },
      detail: { tags, summary: "Check a definition without saving it" },
    },
  )
  .get(
    "/",
    async ({ auth }) => {
      canRead(auth);
      return { workflows: await WorkflowService.list(auth) };
    },
    { auth: true, response: { 200: WorkflowModel.listResponse, ...errors }, detail: { tags, summary: "List workflows" } },
  )
  .post(
    "/",
    ({ auth, body }) => {
      canRead(auth);
      return WorkflowService.create(auth, body);
    },
    {
      auth: true,
      body: WorkflowModel.createBody,
      response: { 200: WorkflowModel.workflow, ...errors },
      detail: { tags, summary: "Create a workflow (tenant admin)" },
    },
  )
  .get(
    "/runs",
    async ({ auth, query }) => {
      canRead(auth);
      return { runs: await WorkflowService.listRuns(auth, null, query.limit) };
    },
    {
      auth: true,
      query: WorkflowModel.runsQuery,
      response: { 200: WorkflowModel.runsResponse, ...errors },
      detail: { tags, summary: "Recent runs of every workflow" },
    },
  )
  .get(
    "/runs/:runId",
    ({ auth, params }) => {
      canRead(auth);
      return WorkflowService.getRun(auth, params.runId);
    },
    {
      auth: true,
      params: WorkflowModel.runParams,
      response: { 200: WorkflowModel.run, ...errors },
      detail: { tags, summary: "Run status, per-step state and output" },
    },
  )
  .post(
    "/runs/:runId/cancel",
    async ({ auth, params }) => ({ cancelled: await WorkflowService.cancel(auth, params.runId) }),
    {
      auth: true,
      params: WorkflowModel.runParams,
      response: { 200: WorkflowModel.cancelledResponse, ...errors },
      detail: { tags, summary: "Cancel a queued or running run" },
    },
  )
  .get(
    "/:id",
    ({ auth, params }) => {
      canRead(auth);
      return WorkflowService.get(auth, params.id);
    },
    {
      auth: true,
      params: WorkflowModel.idParams,
      response: { 200: WorkflowModel.workflow, ...errors },
      detail: { tags, summary: "Get a workflow" },
    },
  )
  .patch(
    "/:id",
    ({ auth, params, body }) => {
      canRead(auth);
      return WorkflowService.update(auth, params.id, body);
    },
    {
      auth: true,
      params: WorkflowModel.idParams,
      body: WorkflowModel.updateBody,
      response: { 200: WorkflowModel.workflow, ...errors },
      detail: { tags, summary: "Update a workflow (tenant admin); a new definition bumps the version" },
    },
  )
  .delete(
    "/:id",
    async ({ auth, params }) => {
      canRead(auth);
      await WorkflowService.remove(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: WorkflowModel.idParams,
      response: { 200: WorkflowModel.deletedResponse, ...errors },
      detail: { tags, summary: "Delete a workflow, its schedule and its runs" },
    },
  )
  .post(
    "/:id/runs",
    ({ auth, params, body, request }) =>
      WorkflowService.start(auth, params.id, body, AuthManager.getRequestId(request)),
    {
      auth: true,
      params: WorkflowModel.idParams,
      body: WorkflowModel.runBody,
      response: { 200: WorkflowModel.run, ...errors },
      detail: {
        tags,
        summary: "Start a run",
        description: "Needs the workflows:run scope (or a tenant admin session). Set waitMs to wait for the result.",
      },
    },
  )
  .get(
    "/:id/runs",
    async ({ auth, params, query }) => {
      canRead(auth);
      return { runs: await WorkflowService.listRuns(auth, params.id, query.limit) };
    },
    {
      auth: true,
      params: WorkflowModel.idParams,
      query: WorkflowModel.runsQuery,
      response: { 200: WorkflowModel.runsResponse, ...errors },
      detail: { tags, summary: "Runs of one workflow" },
    },
  );
