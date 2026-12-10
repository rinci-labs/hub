import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, PlayIcon, PlusIcon, SaveIcon, SquareIcon, Trash2Icon } from "lucide-react";
import type { ApiClient, AuthSession, Workflow, WorkflowRun } from "../api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyRow, ErrorLine, canUseScope, isTenantAdmin } from "./ai-page";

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

const STATUS_VARIANT: Record<WorkflowRun["status"], "default" | "outline" | "destructive" | "secondary"> = {
  queued: "outline",
  running: "secondary",
  succeeded: "default",
  failed: "destructive",
  cancelled: "outline",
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

function RunDetails({ run }: { run: WorkflowRun }) {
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
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Step</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Attempts</TableHead>
            <TableHead>Time</TableHead>
            <TableHead>Output / error</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(run.steps).length === 0 ? (
            <EmptyRow columns={5}>No steps have run yet.</EmptyRow>
          ) : (
            Object.entries(run.steps).map(([id, step]) => (
              <TableRow key={id}>
                <TableCell className="font-medium">{id}</TableCell>
                <TableCell>{step.status}</TableCell>
                <TableCell>{step.attempts ?? "—"}</TableCell>
                <TableCell>{step.durationMs !== undefined ? `${step.durationMs} ms` : "—"}</TableCell>
                <TableCell>
                  <pre className="max-h-40 max-w-xl overflow-auto whitespace-pre-wrap text-xs">
                    {step.error ?? (step.output !== undefined ? pretty(step.output) : "")}
                  </pre>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {run.output !== null && run.output !== undefined ? (
        <div>
          <div className="mb-1 text-sm font-medium">Output</div>
          <pre className="max-h-64 overflow-auto rounded-md border p-2 text-xs">{pretty(run.output)}</pre>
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
}: {
  client: ApiClient;
  cacheKey: string;
  workflow: Workflow;
  canRun: boolean;
}) {
  const queryClient = useQueryClient();
  const key = ["workflows", cacheKey, "runs", workflow.id];
  const [input, setInput] = useState("{}");
  const [selected, setSelected] = useState<string | null>(null);
  const runsQuery = useQuery({
    queryKey: key,
    queryFn: () => client.workflowRuns(workflow.id, 25),
    // Poll while anything is still in flight.
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) => run.status === "queued" || run.status === "running") ? 1500 : false,
  });
  const runs = runsQuery.data?.runs ?? [];
  const current = runs.find((run) => run.id === selected) ?? runs[0];

  const start = useMutation({
    mutationFn: () => client.runWorkflow(workflow.id, parseObject(input, "Input")),
    onSuccess: async (run) => {
      setSelected(run.id);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const cancel = useMutation({
    mutationFn: (run: WorkflowRun) => client.cancelWorkflowRun(run.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Runs</CardTitle>
        <CardDescription>Start a run with a JSON input; it is available to steps as {"{{ input.* }}"}.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <ErrorLine error={runsQuery.error ?? start.error ?? cancel.error} />
        <div className="grid gap-2 md:grid-cols-[1fr_auto]">
          <Textarea className="font-mono text-xs" rows={3} value={input} onChange={(event) => setInput(event.target.value)} />
          <Button disabled={!canRun || !workflow.enabled || start.isPending} onClick={() => start.mutate()}>
            <PlayIcon className="size-4" /> Run
          </Button>
        </div>
        {!canRun ? (
          <p className="text-xs text-muted-foreground">Running needs the workflows:run scope or a tenant admin sign-in.</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {runs.map((run) => (
            <button
              key={run.id}
              className={`rounded-md border px-2 py-1 text-xs ${current?.id === run.id ? "border-primary" : ""}`}
              type="button"
              onClick={() => setSelected(run.id)}
            >
              <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>{" "}
              {new Date(run.createdAt).toLocaleTimeString()}
            </button>
          ))}
        </div>
        {current ? (
          <>
            {(current.status === "queued" || current.status === "running") && canRun ? (
              <div>
                <Button size="sm" variant="outline" onClick={() => cancel.mutate(current)}>
                  <SquareIcon className="size-4" /> Cancel run
                </Button>
              </div>
            ) : null}
            <RunDetails run={current} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No runs yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function EditorCard({
  client,
  cacheKey,
  workflow,
  canManage,
  onSaved,
}: {
  client: ApiClient;
  cacheKey: string;
  workflow: Workflow | null;
  canManage: boolean;
  onSaved: (workflow: Workflow | null) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [definition, setDefinition] = useState("");
  const [cron, setCron] = useState("");
  const [timezone, setTimezone] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [validation, setValidation] = useState<{ ok: boolean; errors: string[]; order: string[] } | null>(null);

  useEffect(() => {
    setName(workflow?.name ?? "");
    setDescription(workflow?.description ?? "");
    setDefinition(pretty(workflow?.definition ?? EXAMPLE_DEFINITION));
    setCron(workflow?.schedule?.cron ?? "");
    setTimezone(workflow?.schedule?.timezone ?? "");
    setEnabled(workflow?.enabled ?? true);
    setValidation(null);
  }, [workflow]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["workflows", cacheKey, "list"] });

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
      await invalidate();
      onSaved(saved);
    },
  });
  const remove = useMutation({
    mutationFn: () => client.removeWorkflow(workflow?.id ?? ""),
    onSuccess: async () => {
      await invalidate();
      onSaved(null);
    },
  });

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>{workflow ? `Edit ${workflow.name}` : "New workflow"}</CardTitle>
        <CardDescription>
          Steps: <code>llm</code>, <code>http</code>, <code>email</code>, <code>transform</code>. Use <code>needs</code>{" "}
          for order, <code>{"{{ steps.<id>.output }}"}</code> to pass data and <code>when</code> to branch.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <ErrorLine error={validate.error ?? save.error ?? remove.error} />
        <div className="grid gap-2 md:grid-cols-2">
          <Input disabled={!canManage} placeholder="Name" value={name} onChange={(event) => setName(event.target.value)} />
          <Input
            disabled={!canManage}
            placeholder="Description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <Input
            disabled={!canManage}
            placeholder="Cron schedule (optional), e.g. 0 9 * * 1-5"
            value={cron}
            onChange={(event) => setCron(event.target.value)}
          />
          <Input
            disabled={!canManage}
            placeholder="Timezone (optional), e.g. Asia/Jakarta"
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input checked={enabled} disabled={!canManage} type="checkbox" onChange={(event) => setEnabled(event.target.checked)} />{" "}
          Enabled
        </label>
        <Textarea
          className="font-mono text-xs"
          disabled={!canManage}
          rows={18}
          spellCheck={false}
          value={definition}
          onChange={(event) => {
            setDefinition(event.target.value);
            setValidation(null);
          }}
        />
        {validation ? (
          <Alert variant={validation.ok ? "default" : "destructive"}>
            <AlertDescription>
              {validation.ok ? `Valid. Order: ${validation.order.join(" → ")}` : validation.errors.join("\n")}
            </AlertDescription>
          </Alert>
        ) : null}
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => validate.mutate()}>
              <CheckIcon className="size-4" /> Validate
            </Button>
            <Button disabled={save.isPending || !name.trim()} onClick={() => save.mutate()}>
              <SaveIcon className="size-4" /> Save
            </Button>
            {workflow ? (
              <Button
                variant="ghost"
                onClick={() => {
                  if (window.confirm(`Delete workflow ${workflow.name} and all its runs?`)) remove.mutate();
                }}
              >
                <Trash2Icon className="size-4" /> Delete
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Only tenant admins can edit workflows.</p>
        )}
      </CardContent>
    </Card>
  );
}

export function WorkflowsPage({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const listQuery = useQuery({
    queryKey: ["workflows", cacheKey, "list"],
    queryFn: () => client.workflows(),
    enabled: Boolean(session.tenant),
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
  const selected = creating ? null : (workflows.find((item) => item.id === selectedId) ?? workflows[0] ?? null);

  return (
    <div className="grid gap-4">
      <Card className="shadow-none">
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Workflows</CardTitle>
            <CardDescription>Chains of AI, HTTP and email steps that run on the queue, on demand or on a schedule.</CardDescription>
          </div>
          {canManage ? (
            <Button
              size="sm"
              onClick={() => {
                setCreating(true);
                setSelectedId(null);
              }}
            >
              <PlusIcon className="size-4" /> New
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          <ErrorLine error={listQuery.error} />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Steps</TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {workflows.length === 0 ? (
                <EmptyRow columns={4}>No workflows yet.</EmptyRow>
              ) : (
                workflows.map((workflow) => (
                  <TableRow
                    key={workflow.id}
                    className={`cursor-pointer ${selected?.id === workflow.id ? "bg-muted" : ""}`}
                    onClick={() => {
                      setCreating(false);
                      setSelectedId(workflow.id);
                    }}
                  >
                    <TableCell className="font-medium">
                      {workflow.name}
                      {workflow.description ? (
                        <div className="text-xs text-muted-foreground">{workflow.description}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>{Array.isArray(workflow.definition.steps) ? workflow.definition.steps.length : 0}</TableCell>
                    <TableCell className="text-xs">
                      {workflow.schedule ? `${workflow.schedule.cron}${workflow.schedule.timezone ? ` (${workflow.schedule.timezone})` : ""}` : "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant={workflow.enabled ? "default" : "outline"}>
                        {workflow.enabled ? "enabled" : "disabled"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {selected || creating ? (
        <EditorCard
          cacheKey={cacheKey}
          canManage={canManage}
          client={client}
          workflow={selected}
          onSaved={(saved) => {
            setCreating(false);
            setSelectedId(saved?.id ?? null);
          }}
        />
      ) : null}
      {selected ? <RunsCard cacheKey={cacheKey} canRun={canRun} client={client} workflow={selected} /> : null}
    </div>
  );
}
