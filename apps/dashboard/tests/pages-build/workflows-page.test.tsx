import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { Workflow, WorkflowRun } from "@/api";
import { WorkflowsPage } from "@/dashboard/workflows-page";
import {
  adminSession,
  apiKeySession,
  deferred,
  expectAbsent,
  expectPresent,
  fakeClient,
  findDialog,
  findTable,
  memberSession,
  noTenantSession,
  pickRowAction,
  quietQueryErrors,
  renderPage,
  rowTexts,
  table,
  waitForNoDialog,
  type FakeClient,
} from "./render-page";

setDefaultTimeout(30_000);
quietQueryErrors();

function workflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: "wf-1",
    name: "Triage",
    description: "Sort incoming mail",
    definition: { steps: [{ id: "a", type: "llm", prompt: "hi" }, { id: "b", type: "transform" }] },
    enabled: true,
    schedule: null,
    version: 3,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "run-0001-aaaa",
    workflowId: "wf-1",
    workflowVersion: 3,
    status: "succeeded",
    trigger: "manual",
    input: {},
    steps: {
      a: { status: "succeeded", attempts: 1, durationMs: 120, output: { text: "done" } },
      b: { status: "skipped" },
    },
    output: { summary: "all good" },
    error: null,
    createdAt: "2026-01-03T10:00:00Z",
    startedAt: "2026-01-03T10:00:00Z",
    finishedAt: "2026-01-03T10:00:01Z",
    ...overrides,
  };
}

const LIST = "Workflows";
const RUNS = "Runs of Triage";
const STEPS = "Run steps";

let fake: FakeClient;

beforeEach(() => {
  fake = fakeClient();
  fake.mocks.workflows.mockResolvedValue({ workflows: [workflow()] });
  fake.mocks.workflowRuns.mockResolvedValue({ runs: [run()] });
});

function renderWorkflows(session = adminSession()) {
  return renderPage(<WorkflowsPage cacheKey="test" client={fake.client} session={session} />);
}

/** The editor's definition textarea; set its whole value (braces cannot be typed by user-event). */
async function setText(user: ReturnType<typeof renderPage>["user"], element: HTMLElement, text: string) {
  await user.clear(element);
  await user.click(element);
  if (text) await user.paste(text);
}

describe("WorkflowsPage: list", () => {
  it("asks for a tenant when none is selected", () => {
    renderWorkflows(noTenantSession());
    expect(screen.getByText("Select or create a tenant first.")).toBeTruthy();
    expect(fake.mocks.workflows).not.toHaveBeenCalled();
  });

  it("shows a loading skeleton, then the workflows", async () => {
    const pending = deferred<{ workflows: Workflow[] }>();
    fake.mocks.workflows.mockReturnValue(pending.promise);
    const { container } = renderWorkflows();
    await waitFor(() => expectPresent(container.querySelector('[aria-busy="true"]')));
    pending.resolve({
      workflows: [workflow(), workflow({ id: "wf-2", name: "Digest", schedule: { cron: "0 9 * * 1", timezone: "Asia/Jakarta" }, enabled: false })],
    });
    await findTable(LIST);
    const [triage, digest] = rowTexts(LIST);
    expect(triage).toContain("Triage");
    expect(triage).toContain("Sort incoming mail");
    expect(triage).toContain("2"); // steps
    expect(triage).toContain("On demand");
    expect(triage).toContain("Enabled");
    expect(digest).toContain("0 9 * * 1 (Asia/Jakarta)");
    expect(digest).toContain("Disabled");
  });

  it("shows the empty state, whose button opens the editor", async () => {
    fake.mocks.workflows.mockResolvedValue({ workflows: [] });
    const { user } = renderWorkflows();
    expect(await screen.findByText("No workflows yet")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Add workflow" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1]!);
    expect(await findDialog("Add workflow")).toBeTruthy();
    expect(fake.mocks.workflowRuns).not.toHaveBeenCalled();
  });

  it("tells a member that only admins create workflows", async () => {
    fake.mocks.workflows.mockResolvedValue({ workflows: [] });
    renderWorkflows(memberSession());
    expect(await screen.findByText("A tenant admin can create workflows here.")).toBeTruthy();
    expectAbsent(screen.queryByRole("button", { name: "Add workflow" }));
  });

  it("shows an error alert when the list fails", async () => {
    fake.mocks.workflows.mockRejectedValue(new Error("Workflows down"));
    renderWorkflows();
    expect(await screen.findByText("Workflows down")).toBeTruthy();
  });

  it("gives an admin New, Edit, Run and Delete", async () => {
    const { user } = renderWorkflows();
    await findTable(LIST);
    expect(screen.getByRole("button", { name: "Add workflow" })).toBeTruthy();
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Triage" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["Edit", "Run", "Delete"]);
  });

  it("gives a member only View definition, opening a read-only editor", async () => {
    const { user } = renderWorkflows(memberSession());
    await findTable(LIST);
    expectAbsent(screen.queryByRole("button", { name: "Add workflow" }));
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Triage" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["View definition"]);
    await user.click(screen.getByRole("menuitem", { name: "View definition" }));

    const dialog = await findDialog("Triage");
    expect(within(dialog).getByText("Only tenant admins can edit workflows.")).toBeTruthy();
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).disabled).toBe(true);
    expect((within(dialog).getByLabelText(/^Definition/) as HTMLTextAreaElement).disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets an API key with workflows:run run but not edit", async () => {
    const { user } = renderWorkflows(apiKeySession(["workflows:run"]));
    await findTable(LIST);
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Triage" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["View definition", "Run"]);
  });
});

describe("WorkflowsPage: editor", () => {
  it("validates the example definition and shows the order", async () => {
    fake.mocks.validateWorkflow.mockResolvedValue({ ok: true, errors: [], order: ["summarize", "classify", "notify"] });
    const { user } = renderWorkflows();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");

    const definition = within(dialog).getByLabelText(/^Definition/) as HTMLTextAreaElement;
    const parsed = JSON.parse(definition.value) as { steps: Array<{ id: string }> };
    expect(parsed.steps.map((step) => step.id)).toEqual(["summarize", "classify", "notify"]);

    await user.click(within(dialog).getByRole("button", { name: "Validate" }));
    expect(await within(dialog).findByText("Valid. Order: summarize, classify, notify")).toBeTruthy();
    expect(fake.mocks.validateWorkflow.mock.calls[0]![0]).toEqual(parsed);

    // Editing the definition clears the result.
    await user.type(definition, " ");
    expectAbsent(within(dialog).queryByText(/Valid\. Order/));
  });

  it("shows validation errors from the server", async () => {
    fake.mocks.validateWorkflow.mockResolvedValue({ ok: false, errors: ["step b: unknown type", "cycle a -> b"], order: [] });
    const { user } = renderWorkflows();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");
    await user.click(within(dialog).getByRole("button", { name: "Validate" }));
    const alert = await within(dialog).findByText(/step b: unknown type/);
    expect(alert.textContent).toBe("step b: unknown type\ncycle a -> b");
  });

  it("refuses invalid JSON before validating", async () => {
    const { user } = renderWorkflows();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");
    await setText(user, within(dialog).getByLabelText(/^Definition/), "{oops");
    await user.click(within(dialog).getByRole("button", { name: "Validate" }));
    expect(await within(dialog).findByText(/^Definition is not valid JSON/)).toBeTruthy();
    expect(fake.mocks.validateWorkflow).not.toHaveBeenCalled();

    await setText(user, within(dialog).getByLabelText(/^Definition/), "[1]");
    await user.click(within(dialog).getByRole("button", { name: "Validate" }));
    expect(await within(dialog).findByText("Definition must be a JSON object")).toBeTruthy();
  });

  it("creates a workflow with the exact payload, closes, refreshes and selects it", async () => {
    const created = workflow({ id: "wf-2", name: "Digest", description: null });
    fake.mocks.createWorkflow.mockResolvedValue(created);
    const { user } = renderWorkflows();
    await findTable(LIST);
    expect(fake.mocks.workflows).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");

    const submit = within(dialog).getByRole("button", { name: "Add workflow" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText(/^Name/), " Digest ");
    expect(submit.disabled).toBe(false);
    await user.type(within(dialog).getByLabelText(/^Cron schedule/), " 0 9 * * 1 ");
    await user.type(within(dialog).getByLabelText(/^Timezone/), "Asia/Jakarta");
    await setText(user, within(dialog).getByLabelText(/^Definition/), '{"steps":[{"id":"x","type":"transform"}]}');

    fake.mocks.workflows.mockResolvedValue({ workflows: [workflow(), created] });
    fake.mocks.workflowRuns.mockResolvedValue({ runs: [] });
    await user.click(submit);

    await waitFor(() => expect(fake.mocks.createWorkflow).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createWorkflow.mock.calls[0]![0]).toEqual({
      name: "Digest",
      description: null,
      definition: { steps: [{ id: "x", type: "transform" }] },
      enabled: true,
      schedule: { cron: "0 9 * * 1", timezone: "Asia/Jakarta" },
    });
    await waitForNoDialog();
    expect(fake.mocks.workflows).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Runs of Digest")).toBeTruthy();
    await waitFor(() => expect(fake.mocks.workflowRuns).toHaveBeenCalledWith("wf-2", 25));
  });

  it("sends no schedule without a cron and enabled: false when cleared", async () => {
    fake.mocks.createWorkflow.mockResolvedValue(workflow({ id: "wf-3" }));
    const { user } = renderWorkflows();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");
    await user.type(within(dialog).getByLabelText(/^Name/), "Off");
    await user.type(within(dialog).getByLabelText(/^Description/), "Paused one");
    await user.type(within(dialog).getByLabelText(/^Timezone/), "UTC"); // ignored without cron
    await user.click(within(dialog).getByRole("checkbox", { name: "Enabled" }));
    await user.click(within(dialog).getByRole("button", { name: "Add workflow" }));
    await waitFor(() => expect(fake.mocks.createWorkflow).toHaveBeenCalledTimes(1));
    const input = fake.mocks.createWorkflow.mock.calls[0]![0];
    expect(input).toMatchObject({ name: "Off", description: "Paused one", enabled: false, schedule: null });
  });

  it("keeps the editor open and shows the server error", async () => {
    fake.mocks.createWorkflow.mockRejectedValue(new Error("Name already used"));
    const { user } = renderWorkflows();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "Add workflow" }));
    const dialog = await findDialog("Add workflow");
    await user.type(within(dialog).getByLabelText(/^Name/), "Triage");
    await user.click(within(dialog).getByRole("button", { name: "Add workflow" }));
    expect(await within(dialog).findByText("Name already used")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add workflow" })).toBeTruthy();
  });

  it("pre-fills the edit form and saves through updateWorkflow", async () => {
    const existing = workflow({ schedule: { cron: "*/5 * * * *", timezone: "Europe/Berlin" } });
    fake.mocks.workflows.mockResolvedValue({ workflows: [existing] });
    fake.mocks.updateWorkflow.mockResolvedValue({ ...existing, enabled: false });
    const { user } = renderWorkflows();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Triage", "Edit");
    const dialog = await findDialog("Edit Triage");

    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("Triage");
    expect((within(dialog).getByLabelText(/^Description/) as HTMLInputElement).value).toBe("Sort incoming mail");
    expect((within(dialog).getByLabelText(/^Cron schedule/) as HTMLInputElement).value).toBe("*/5 * * * *");
    expect((within(dialog).getByLabelText(/^Timezone/) as HTMLInputElement).value).toBe("Europe/Berlin");
    expect((within(dialog).getByLabelText(/^Definition/) as HTMLTextAreaElement).value).toBe(
      JSON.stringify(existing.definition, null, 2),
    );

    // Enabled/disabled is set from the editor (there is no row toggle).
    await user.click(within(dialog).getByRole("checkbox", { name: "Enabled" }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fake.mocks.updateWorkflow).toHaveBeenCalledTimes(1));
    const [id, input] = fake.mocks.updateWorkflow.mock.calls[0]!;
    expect(id).toBe("wf-1");
    expect(input).toEqual({
      name: "Triage",
      description: "Sort incoming mail",
      definition: existing.definition,
      enabled: false,
      schedule: { cron: "*/5 * * * *", timezone: "Europe/Berlin" },
    });
    await waitForNoDialog();
  });

  it("asks before deleting: cancel keeps the workflow, confirm removes it", async () => {
    fake.mocks.removeWorkflow.mockResolvedValue({ deleted: true });
    const { user } = renderWorkflows();
    await findTable(LIST);

    await pickRowAction(user, LIST, "Triage", "Delete");
    let dialog = await findDialog("Delete Triage?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    expect(fake.mocks.removeWorkflow).not.toHaveBeenCalled();

    fake.mocks.workflows.mockResolvedValue({ workflows: [] });
    await pickRowAction(user, LIST, "Triage", "Delete");
    dialog = await findDialog("Delete Triage?");
    await user.click(within(dialog).getByRole("button", { name: "Delete workflow" }));
    await waitFor(() => expect(fake.mocks.removeWorkflow).toHaveBeenCalledWith("wf-1"));
    expect(await screen.findByText("No workflows yet")).toBeTruthy();
    expectAbsent(screen.queryByText(RUNS));
  });

  it("shows a failed delete as an error alert", async () => {
    fake.mocks.removeWorkflow.mockRejectedValue(new Error("Delete refused"));
    const { user } = renderWorkflows();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Triage", "Delete");
    await user.click(within(await findDialog("Delete Triage?")).getByRole("button", { name: "Delete workflow" }));
    expect(await screen.findByText("Delete refused")).toBeTruthy();
  });
});

describe("WorkflowsPage: runs", () => {
  it("lists the selected workflow's runs and the latest run's steps", async () => {
    renderWorkflows();
    await findTable(RUNS);
    expect(fake.mocks.workflowRuns).toHaveBeenCalledWith("wf-1", 25);
    const [row] = rowTexts(RUNS);
    expect(row).toContain("succeeded");
    expect(row).toContain("manual");
    expect(row).toContain("v3");

    const steps = rowTexts(STEPS);
    expect(steps).toHaveLength(2);
    expect(steps[0]).toContain("a");
    expect(steps[0]).toContain("succeeded");
    expect(steps[0]).toContain("120 ms");
    expect(steps[0]).toContain('"text": "done"');
    expect(steps[1]).toContain("skipped");
    expect(steps[1]).toContain("None");
    expect(screen.getByText(/"summary": "all good"/)).toBeTruthy();
  });

  it("shows the selected run's error and lets another run be picked", async () => {
    fake.mocks.workflowRuns.mockResolvedValue({
      runs: [
        run(),
        run({
          id: "run-0002-bbbb",
          status: "failed",
          trigger: "schedule",
          createdAt: "2026-01-02T10:00:00Z",
          error: "Step a failed",
          steps: { a: { status: "failed", error: "HTTP 500", attempts: 3 } },
          output: null,
        }),
      ],
    });
    const { user } = renderWorkflows();
    await findTable(RUNS);
    expectAbsent(screen.queryByText("Step a failed"));
    const rows = within(table(RUNS)).getAllByRole("row");
    await user.click(within(rows[2]!).getByText("schedule"));
    expect(await screen.findByText("Step a failed")).toBeTruthy();
    expect(rowTexts(STEPS)[0]).toContain("HTTP 500");
  });

  it("shows the runs empty state", async () => {
    fake.mocks.workflowRuns.mockResolvedValue({ runs: [] });
    renderWorkflows();
    expect(await screen.findByText("No runs yet")).toBeTruthy();
    expect(screen.getByText("Start a run with a JSON input to see each step here.")).toBeTruthy();
  });

  it("shows an error alert when the runs query fails", async () => {
    fake.mocks.workflowRuns.mockRejectedValue(new Error("Runs down"));
    renderWorkflows();
    expect(await screen.findByText("Runs down")).toBeTruthy();
  });

  it("switches the runs card when another workflow is clicked", async () => {
    fake.mocks.workflows.mockResolvedValue({ workflows: [workflow(), workflow({ id: "wf-2", name: "Digest" })] });
    const { user } = renderWorkflows();
    await findTable(RUNS);
    const rows = within(table(LIST)).getAllByRole("row");
    await user.click(within(rows[2]!).getByText("Digest"));
    expect(await screen.findByText("Runs of Digest")).toBeTruthy();
    await waitFor(() => expect(fake.mocks.workflowRuns).toHaveBeenCalledWith("wf-2", 25));
  });

  it("starts a run with the parsed JSON input, closes and shows the new run", async () => {
    const started = run({ id: "run-0009-new", status: "queued", steps: {}, output: null, createdAt: "2026-01-04T10:00:00Z" });
    fake.mocks.runWorkflow.mockResolvedValue(started);
    const { user } = renderWorkflows();
    await findTable(RUNS);
    await user.click(screen.getByRole("button", { name: "Run" }));
    const dialog = await findDialog("Run Triage");
    const input = within(dialog).getByLabelText(/^Input/) as HTMLTextAreaElement;
    expect(input.value).toBe("{}");

    fake.mocks.workflowRuns.mockResolvedValue({ runs: [started, run()] });
    await setText(user, input, '{"text":"hello","notify":"a@example.com"}');
    await user.click(within(dialog).getByRole("button", { name: "Start run" }));

    await waitFor(() => expect(fake.mocks.runWorkflow).toHaveBeenCalledTimes(1));
    expect(fake.mocks.runWorkflow.mock.calls[0]).toEqual(["wf-1", { text: "hello", notify: "a@example.com" }]);
    await waitForNoDialog();
    expect(await screen.findByText("No steps have run yet")).toBeTruthy();
    expect(rowTexts(RUNS)[0]).toContain("queued");
  });

  it("refuses invalid or non-object input and keeps the run modal open", async () => {
    fake.mocks.runWorkflow.mockRejectedValue(new Error("Workflow is disabled"));
    const { user } = renderWorkflows();
    await findTable(RUNS);
    await pickRowAction(user, LIST, "Triage", "Run");
    const dialog = await findDialog("Run Triage");
    const input = within(dialog).getByLabelText(/^Input/);

    await setText(user, input, "{bad");
    await user.click(within(dialog).getByRole("button", { name: "Start run" }));
    expect(await within(dialog).findByText(/^Input is not valid JSON/)).toBeTruthy();

    await setText(user, input, '"text"');
    await user.click(within(dialog).getByRole("button", { name: "Start run" }));
    expect(await within(dialog).findByText("Input must be a JSON object")).toBeTruthy();
    expect(fake.mocks.runWorkflow).not.toHaveBeenCalled();

    await setText(user, input, "{}");
    await user.click(within(dialog).getByRole("button", { name: "Start run" }));
    expect(await within(dialog).findByText("Workflow is disabled")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Run Triage" })).toBeTruthy();
  });

  it("cannot start a run of a disabled workflow", async () => {
    fake.mocks.workflows.mockResolvedValue({ workflows: [workflow({ enabled: false })] });
    const { user } = renderWorkflows();
    await findTable(RUNS);
    expect(screen.getByText("This workflow is disabled. Enable it to start new runs.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Triage" }));
    const runItem = await screen.findByRole("menuitem", { name: "Run" });
    expect(runItem.getAttribute("aria-disabled")).toBe("true");
  });

  it("hides running for a member", async () => {
    renderWorkflows(memberSession());
    await findTable(RUNS);
    expectAbsent(screen.queryByRole("button", { name: "Run" }));
    expect(screen.getByText("Running needs the workflows:run scope or a tenant admin sign-in.")).toBeTruthy();
  });

  it("cancels a running run from the details and from the row menu", async () => {
    fake.mocks.workflowRuns.mockResolvedValue({
      runs: [run({ id: "run-0003-live", status: "running", steps: { a: { status: "running" } }, output: null })],
    });
    fake.mocks.cancelWorkflowRun.mockResolvedValue({ cancelled: true });
    const { user } = renderWorkflows();
    await findTable(RUNS);

    await user.click(screen.getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(fake.mocks.cancelWorkflowRun).toHaveBeenCalledWith("run-0003-live"));

    await pickRowAction(user, RUNS, "run run-0003", "Cancel run");
    await waitFor(() => expect(fake.mocks.cancelWorkflowRun).toHaveBeenCalledTimes(2));
  });

  it("offers no cancel for finished runs", async () => {
    renderWorkflows();
    await findTable(RUNS);
    expectAbsent(screen.queryByRole("button", { name: "Cancel run" }));
    expectAbsent(within(table(RUNS)).queryByRole("button", { name: /Actions for/ }));
  });

  it("shows a failed cancel as an error", async () => {
    fake.mocks.workflowRuns.mockResolvedValue({ runs: [run({ status: "queued", steps: {} })] });
    fake.mocks.cancelWorkflowRun.mockRejectedValue(new Error("Already finished"));
    const { user } = renderWorkflows();
    await findTable(RUNS);
    await user.click(screen.getByRole("button", { name: "Cancel run" }));
    expect(await screen.findByText("Already finished")).toBeTruthy();
  });
});
