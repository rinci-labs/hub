import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, EyeIcon, PencilIcon, PlayIcon, PlusIcon, SquareIcon, Trash2Icon } from "lucide-react";
import type { ApiClient, AuthSession, Workflow, WorkflowRun, WorkflowStepState } from "../api";
import { FormField, FormModal, FormRow, ResourceTable, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorLine, canUseScope, errorMessage, isTenantAdmin } from "./ai-page";

const EXAMPLE_DEFINITION = {
  steps: [
    {
      id: "summarize",
      type: "llm",
      prompt: "Summarize in one sentence: {{ input.text }}",
      maxTokens: 200,
    },
    {
      id: "classify",
      type: "llm",
      needs: ["summarize"],
      json: true,
      prompt: 'Return {"urgent": true|false} for: {{ steps.summarize.output.text }}',
    },
    {
      id: "notify",
      type: "email",
      needs: ["summarize", "classify"],
      when: "{{ steps.classify.output.json.urgent }}",
      to: "{{ input.notify }}",
      subject: "Urgent: {{ input.title }}",
      text: "{{ steps.summarize.output.text }}",
    },
  ],
  output: {
    summary: "{{ steps.summarize.output.text }}",
    urgent: "{{ steps.classify.output.json.urgent }}",
  },
};

type BadgeVariant = "default" | "outline" | "destructive" | "secondary";

const STATUS_VARIANT: Record<WorkflowRun["status"], BadgeVariant> = {
  queued: "outline",
  running: "secondary",
  succeeded: "default",
  failed: "destructive",
  cancelled: "outline",
};

const STEP_VARIANT: Record<WorkflowStepState["status"], BadgeVariant> = {
  pending: "outline",
  running: "secondary",
  succeeded: "default",
  failed: "destructive",
  skipped: "outline",
};

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object`);
  return value as Record<string, unknown>;
}

function isInFlight(run: WorkflowRun): boolean {
  return run.status === "queued" || run.status === "running";
}

function stepCount(workflow: Workflow): number {
  return Array.isArray(workflow.definition.steps) ? workflow.definition.steps.length : 0;
}

function None() {
  return <span className="text-xs text-muted-foreground">None</span>;
}

// ---------------------------------------------------------------- run view

function RunDetails({ run }: { run: WorkflowRun }) {
  const steps = Object.entries(run.steps).map(([id, step]) => ({ id, ...step }));
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>
        <span className="text-muted-foreground">
          {run.trigger} · v{run.workflowVersion} · {new Date(run.createdAt).toLocaleString()}
        </span>
      </div>
      {run.error ? (
        <Alert variant="destructive">
          <AlertDescription>{run.error}</AlertDescription>
        </Alert>
      ) : null}
      <ResourceTable
        aria-label="Run steps"
        columns={[
          {
            id: "status",
            header: "Status",
            className: "w-28",
            cell: (step) => <Badge variant={STEP_VARIANT[step.status]}>{step.status}</Badge>,
          },
          {
            id: "attempts",
            header: "Attempts",
            className: "w-24",
            align: "end",
            cell: (step) => step.attempts ?? <None />,
          },
          {
            id: "time",
            header: "Time",
            className: "w-24",
            align: "end",
            cell: (step) => (step.durationMs !== undefined ? `${step.durationMs} ms` : <None />),
          },
          {
            id: "output",
            header: "Output or error",
            cell: (step) =>
              step.error ? (
                <pre className="max-h-40 overflow-auto text-xs whitespace-pre-wrap text-destructive">{step.error}</pre>
              ) : step.output !== undefined ? (
                <pre className="max-h-40 overflow-auto text-xs whitespace-pre-wrap">{pretty(step.output)}</pre>
              ) : (
                <None />
              ),
          },
        ]}
        empty={{ title: "No steps have run yet" }}
        primary={{ id: "step", header: "Step", className: "w-[18%]", cell: (step) => step.id }}
        rowKey={(step) => step.id}
        rows={steps}
      />
      {run.output !== null && run.output !== undefined ? (
        <div className="grid gap-1">
          <div className="text-sm font-medium">Output</div>
          <pre className="max-h-64 overflow-auto rounded-lg border p-3 text-xs">{pretty(run.output)}</pre>
        </div>
      ) : null}
    </div>
  );
}

function RunsCard({
  client,
  cacheKey,
  workflow,
  canRun,
  selectedRunId,
  onSelectRun,
  onStartRun,
}: {
  client: ApiClient;
  cacheKey: string;
  workflow: Workflow;
  canRun: boolean;
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
  onStartRun: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ["workflows", cacheKey, "runs", workflow.id];
  const runsQuery = useQuery({
    queryKey: key,
    queryFn: () => client.workflowRuns(workflow.id, 25),
    // Poll while anything is still in flight.
    refetchInterval: (query) => (query.state.data?.runs.some(isInFlight) ? 1500 : false),
  });
  const runs = runsQuery.data?.runs ?? [];
  const current = runs.find((run) => run.id === selectedRunId) ?? runs[0];

  const cancel = useMutation({
    mutationFn: (run: WorkflowRun) => client.cancelWorkflowRun(run.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <SectionCard
      action={
        canRun ? (
          <Button isDisabled={!workflow.enabled} onPress={onStartRun} size="sm">
            <PlayIcon className="size-4" /> Run
          </Button>
        ) : undefined
      }
      description={
        canRun
          ? workflow.enabled
            ? "Runs of this workflow, newest first. Select one to see its steps."
            : "This workflow is disabled. Enable it to start new runs."
          : "Running needs the workflows:run scope or a tenant admin sign-in."
      }
      title={`Runs of ${workflow.name}`}
    >
      <ErrorLine error={runsQuery.error ?? cancel.error} />
      <ResourceTable
        actions={(run) =>
          canRun && isInFlight(run)
            ? [
                {
                  label: "Cancel run",
                  icon: <SquareIcon className="size-4" />,
                  destructive: true,
                  disabled: cancel.isPending,
                  onSelect: () => cancel.mutate(run),
                },
              ]
            : []
        }
        aria-label={`Runs of ${workflow.name}`}
        columns={[
          {
            id: "status",
            header: "Status",
            className: "w-32",
            cell: (run) => <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>,
          },
          { id: "trigger", header: "Trigger", className: "w-32", cell: (run) => run.trigger },
          { id: "version", header: "Version", className: "w-24", align: "end", cell: (run) => `v${run.workflowVersion}` },
        ]}
        empty={{
          title: "No runs yet",
          description:
            canRun && workflow.enabled
              ? "Start a run with a JSON input to see each step here."
              : "Runs of this workflow show up here.",
        }}
        loading={runsQuery.isLoading}
        onRowClick={(run) => onSelectRun(run.id)}
        primary={{
          id: "started",
          header: "Started",
          cell: (run) => (
            <span className={run.id === current?.id ? "text-primary" : undefined}>
              {new Date(run.createdAt).toLocaleString()}
            </span>
          ),
        }}
        rowKey={(run) => run.id}
        rowLabel={(run) => `run ${run.id.slice(0, 8)}`}
        rows={runs}
      />
      {current ? (
        <div className="grid gap-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium">Run details</div>
            {isInFlight(current) && canRun ? (
              <Button isDisabled={cancel.isPending} onPress={() => cancel.mutate(current)} size="sm" variant="outline">
                <SquareIcon className="size-4" /> Cancel run
              </Button>
            ) : null}
          </div>
          <RunDetails run={current} />
        </div>
      ) : null}
    </SectionCard>
  );
}

// ------------------------------------------------------------------ modals

type Validation = { ok: boolean; errors: string[]; order: string[] };

function WorkflowEditorModal({
  client,
  cacheKey,
  open,
  workflow,
  canManage,
  onOpenChange,
  onSaved,
}: {
  client: ApiClient;
  cacheKey: string;
  open: boolean;
  workflow: Workflow | null;
  canManage: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (workflow: Workflow) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [definition, setDefinition] = useState("");
  const [cron, setCron] = useState("");
  const [timezone, setTimezone] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [validation, setValidation] = useState<Validation | null>(null);

  const validate = useMutation({
    mutationFn: () => client.validateWorkflow(parseObject(definition, "Definition")),
    onSuccess: setValidation,
  });
  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        description: description.trim() || null,
        definition: parseObject(definition, "Definition"),
        enabled,
        schedule: cron.trim() ? { cron: cron.trim(), ...(timezone.trim() ? { timezone: timezone.trim() } : {}) } : null,
      };
      return workflow ? client.updateWorkflow(workflow.id, input) : client.createWorkflow(input);
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows", cacheKey, "list"] });
      onSaved(saved);
    },
  });

  // Fill the form each time the modal opens, from the workflow or the example.
  const { reset: resetSave } = save;
  const { reset: resetValidate } = validate;
  useEffect(() => {
    if (!open) return;
    setName(workflow?.name ?? "");
    setDescription(workflow?.description ?? "");
    setDefinition(pretty(workflow?.definition ?? EXAMPLE_DEFINITION));
    setCron(workflow?.schedule?.cron ?? "");
    setTimezone(workflow?.schedule?.timezone ?? "");
    setEnabled(workflow?.enabled ?? true);
    setValidation(null);
    resetSave();
    resetValidate();
  }, [open, workflow, resetSave, resetValidate]);

  const readOnly = !canManage;
  const title = workflow ? (readOnly ? workflow.name : `Edit ${workflow.name}`) : "Add workflow";

  return (
    <FormModal
      canSubmit={canManage && Boolean(name.trim())}
      description={
        <>
          Steps: <code>llm</code>, <code>http</code>, <code>email</code>, <code>transform</code>. Use <code>needs</code>{" "}
          for order, <code>{"{{ steps.<id>.output }}"}</code> to pass data and <code>when</code> to branch.
        </>
      }
      error={errorMessage(save.error ?? validate.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => save.mutate()}
      open={open}
      pending={save.isPending}
      size="xl"
      submitLabel={workflow ? "Save changes" : "Add workflow"}
      title={title}
    >
      {readOnly ? (
        <Alert>
          <AlertDescription>Only tenant admins can edit workflows.</AlertDescription>
        </Alert>
      ) : null}
      <FormRow>
        <FormField htmlFor="workflow-name" label="Name" required>
          <Input
            autoFocus
            disabled={readOnly}
            id="workflow-name"
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </FormField>
        <FormField hint="Optional." htmlFor="workflow-description" label="Description">
          <Input
            disabled={readOnly}
            id="workflow-description"
            onChange={(event) => setDescription(event.target.value)}
            value={description}
          />
        </FormField>
      </FormRow>
      <FormRow>
        <FormField hint="Optional. Leave empty to run on demand only." htmlFor="workflow-cron" label="Cron schedule">
          <Input
            disabled={readOnly}
            id="workflow-cron"
            onChange={(event) => setCron(event.target.value)}
            placeholder="0 9 * * 1-5"
            value={cron}
          />
        </FormField>
        <FormField hint="Optional. Defaults to UTC." htmlFor="workflow-timezone" label="Timezone">
          <Input
            disabled={readOnly}
            id="workflow-timezone"
            onChange={(event) => setTimezone(event.target.value)}
            placeholder="Asia/Jakarta"
            value={timezone}
          />
        </FormField>
      </FormRow>
      <div className="flex items-center gap-2 text-sm">
        <Checkbox aria-label="Enabled" checked={enabled} disabled={readOnly} onCheckedChange={setEnabled} />
        <span>Enabled</span>
      </div>
      <FormField htmlFor="workflow-definition" label="Definition (JSON)">
        <Textarea
          className="min-h-72 font-mono text-xs"
          disabled={readOnly}
          id="workflow-definition"
          onChange={(event) => {
            setDefinition(event.target.value);
            setValidation(null);
            validate.reset();
          }}
          rows={18}
          spellCheck={false}
          value={definition}
        />
      </FormField>
      <div className="flex flex-wrap items-start gap-3">
        <Button
          loading={validate.isPending}
          onPress={() => validate.mutate()}
          size="sm"
          type="button"
          variant="outline"
        >
          <CheckIcon className="size-4" /> Validate
        </Button>
        {validation ? (
          <Alert className="min-w-0 flex-1" variant={validation.ok ? "default" : "destructive"}>
            <AlertDescription className="whitespace-pre-wrap">
              {validation.ok ? `Valid. Order: ${validation.order.join(", ")}` : validation.errors.join("\n")}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </FormModal>
  );
}

function RunModal({
  client,
  cacheKey,
  workflow,
  onOpenChange,
  onStarted,
}: {
  client: ApiClient;
  cacheKey: string;
  workflow: Workflow | null;
  onOpenChange: (open: boolean) => void;
  onStarted: (run: WorkflowRun) => void;
}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("{}");
  const start = useMutation({
    mutationFn: (target: Workflow) => client.runWorkflow(target.id, parseObject(input, "Input")),
    onSuccess: async (run, target) => {
      setInput("{}");
      onStarted(run);
      await queryClient.invalidateQueries({ queryKey: ["workflows", cacheKey, "runs", target.id] });
    },
  });

  const { reset } = start;
  useEffect(() => {
    if (workflow) reset();
  }, [workflow, reset]);

  return (
    <FormModal
      canSubmit={Boolean(workflow?.enabled)}
      description={
        <>
          The input is a JSON object, available to steps as <code>{"{{ input.* }}"}</code>.
        </>
      }
      error={errorMessage(start.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        if (workflow) start.mutate(workflow);
      }}
      open={workflow !== null}
      pending={start.isPending}
      pendingLabel="Starting..."
      size="lg"
      submitLabel="Start run"
      title={workflow ? `Run ${workflow.name}` : "Run workflow"}
    >
      <FormField htmlFor="workflow-run-input" label="Input (JSON)">
        <Textarea
          autoFocus
          className="font-mono text-xs"
          id="workflow-run-input"
          onChange={(event) => setInput(event.target.value)}
          rows={8}
          spellCheck={false}
          value={input}
        />
      </FormField>
    </FormModal>
  );
}

// -------------------------------------------------------------------- page

export function WorkflowsPage({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Workflow | null>(null);
  const [runTarget, setRunTarget] = useState<Workflow | null>(null);
  const listQuery = useQuery({
    queryKey: ["workflows", cacheKey, "list"],
    queryFn: () => client.workflows(),
    enabled: Boolean(session.tenant),
  });
  const remove = useMutation({
    mutationFn: (workflow: Workflow) => client.removeWorkflow(workflow.id),
    onSuccess: async (_result, workflow) => {
      if (selectedId === workflow.id) setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["workflows", cacheKey, "list"] });
    },
  });

  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>Select or create a tenant first.</AlertDescription>
      </Alert>
    );
  }

  const canManage = isTenantAdmin(session);
  const canRun = canUseScope(session, "workflows:run");
  const workflows = listQuery.data?.workflows ?? [];
  const selected = workflows.find((item) => item.id === selectedId) ?? workflows[0] ?? null;

  function select(workflow: Workflow) {
    if (workflow.id !== selected?.id) setSelectedRunId(null);
    setSelectedId(workflow.id);
  }

  function openEditor(workflow: Workflow | null) {
    setEditing(workflow);
    setEditorOpen(true);
  }

  async function confirmRemove(workflow: Workflow) {
    const ok = await confirm({
      title: `Delete ${workflow.name}?`,
      description: "The workflow and all of its runs are deleted. This can't be undone.",
      confirmLabel: "Delete workflow",
    });
    if (ok) remove.mutate(workflow);
  }

  const newButton = canManage ? (
    <Button onPress={() => openEditor(null)} size="sm">
      <PlusIcon className="size-4" /> Add workflow
    </Button>
  ) : undefined;

  return (
    <div className="grid gap-4">
      <SectionCard
        action={newButton}
        description="Chains of AI, HTTP and email steps that run on the queue, on demand or on a schedule."
        title="Workflows"
      >
        <ErrorLine error={listQuery.error ?? remove.error} />
        <ResourceTable
          actions={(workflow) => [
            canManage
              ? { label: "Edit", icon: <PencilIcon className="size-4" />, onSelect: () => openEditor(workflow) }
              : { label: "View definition", icon: <EyeIcon className="size-4" />, onSelect: () => openEditor(workflow) },
            ...(canRun
              ? [
                  {
                    label: "Run",
                    icon: <PlayIcon className="size-4" />,
                    disabled: !workflow.enabled,
                    onSelect: () => {
                      select(workflow);
                      setRunTarget(workflow);
                    },
                  },
                ]
              : []),
            ...(canManage
              ? [
                  {
                    label: "Delete",
                    icon: <Trash2Icon className="size-4" />,
                    destructive: true,
                    onSelect: () => void confirmRemove(workflow),
                  },
                ]
              : []),
          ]}
          aria-label="Workflows"
          columns={[
            { id: "steps", header: "Steps", className: "w-20", align: "end", cell: stepCount },
            {
              id: "schedule",
              header: "Schedule",
              className: "w-[28%]",
              cell: (workflow) =>
                workflow.schedule ? (
                  <span className="font-mono text-xs">
                    {workflow.schedule.cron}
                    {workflow.schedule.timezone ? ` (${workflow.schedule.timezone})` : ""}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">On demand</span>
                ),
            },
            {
              id: "status",
              header: "Status",
              className: "w-28",
              cell: (workflow) => (
                <Badge variant={workflow.enabled ? "default" : "outline"}>
                  {workflow.enabled ? "Enabled" : "Disabled"}
                </Badge>
              ),
            },
          ]}
          empty={{
            title: "No workflows yet",
            description: canManage
              ? "Add one: start from the example definition and change the steps to fit."
              : "A tenant admin can create workflows here.",
            action: canManage ? (
              <Button onPress={() => openEditor(null)} size="sm" variant="outline">
                <PlusIcon className="size-4" /> Add workflow
              </Button>
            ) : undefined,
          }}
          loading={listQuery.isLoading}
          onRowClick={select}
          primary={{
            id: "name",
            header: "Name",
            cell: (workflow) => (
              <div className="grid min-w-0">
                <span className={workflow.id === selected?.id ? "truncate text-primary" : "truncate"}>
                  {workflow.name}
                </span>
                {workflow.description ? (
                  <span className="truncate text-xs font-normal text-muted-foreground">{workflow.description}</span>
                ) : null}
              </div>
            ),
          }}
          rowKey={(workflow) => workflow.id}
          rowLabel={(workflow) => workflow.name}
          rows={workflows}
        />
      </SectionCard>

      {selected ? (
        <RunsCard
          cacheKey={cacheKey}
          canRun={canRun}
          client={client}
          onSelectRun={setSelectedRunId}
          onStartRun={() => setRunTarget(selected)}
          selectedRunId={selectedRunId}
          workflow={selected}
        />
      ) : null}

      <WorkflowEditorModal
        cacheKey={cacheKey}
        canManage={canManage}
        client={client}
        onOpenChange={setEditorOpen}
        onSaved={(saved) => {
          setEditorOpen(false);
          select(saved);
        }}
        open={editorOpen}
        workflow={editing}
      />
      <RunModal
        cacheKey={cacheKey}
        client={client}
        onOpenChange={(next) => {
          if (!next) setRunTarget(null);
        }}
        onStarted={(run) => {
          setRunTarget(null);
          setSelectedId(run.workflowId);
          setSelectedRunId(run.id);
        }}
        workflow={runTarget}
      />
    </div>
  );
}
