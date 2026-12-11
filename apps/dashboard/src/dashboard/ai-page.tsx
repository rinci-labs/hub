import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilIcon, PlusIcon, PowerIcon, SendIcon, Trash2Icon } from "lucide-react";
import type { AiChatResult, AiProvider, AiProviderType, ApiClient, AuthSession } from "../api";
import { FormField, FormModal, FormRow, ResourceTable, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";

export function ErrorLine({ error }: { error: unknown }) {
  if (!(error instanceof Error)) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

export function errorMessage(error: unknown): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : String(error);
}

export function isTenantAdmin(session: AuthSession): boolean {
  return session.platformAdmin || session.tenant?.role === "owner" || session.tenant?.role === "admin";
}

/** Mirrors the API: keys need the scope; signed-in sessions need tenant admin. */
export function canUseScope(session: AuthSession, scope: string): boolean {
  if (session.scopes.includes("*") || session.scopes.includes(scope)) return true;
  return session.method === "session" && isTenantAdmin(session);
}

const number = new Intl.NumberFormat();

function Dim({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

// --------------------------------------------------------------- providers

const PROVIDER_TYPES: Array<{ value: AiProviderType; label: string }> = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI-compatible" },
  { value: "gemini", label: "Gemini" },
];

const PROVIDER_TYPE_LABEL = Object.fromEntries(PROVIDER_TYPES.map((item) => [item.value, item.label])) as Record<
  AiProviderType,
  string
>;

const PROVIDER_HINTS: Record<AiProviderType, string> = {
  anthropic: "Claude via the Anthropic API.",
  openai: "OpenAI or any OpenAI-compatible server (OpenRouter, Groq, vLLM, Ollama) via base URL.",
  gemini: "Google Gemini API.",
};

type ProviderForm = {
  name: string;
  type: AiProviderType;
  baseUrl: string;
  models: string;
  defaultModel: string;
  priority: string;
  secret: string;
};

const EMPTY_PROVIDER_FORM: ProviderForm = {
  name: "",
  type: "anthropic",
  baseUrl: "",
  models: "",
  defaultModel: "",
  priority: "0",
  secret: "",
};

function providerFormFrom(provider: AiProvider): ProviderForm {
  return {
    name: provider.name,
    type: provider.type,
    baseUrl: provider.config.baseUrl ?? "",
    models: provider.config.models?.join(", ") ?? "",
    defaultModel: provider.config.defaultModel ?? "",
    priority: String(provider.priority),
    secret: "",
  };
}

/** The config the form describes. PATCH replaces config whole, so keep fields the form does not edit. */
function providerConfig(form: ProviderForm, base?: AiProvider["config"]): AiProvider["config"] {
  const models = form.models
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  return {
    ...(base?.pricing ? { pricing: base.pricing } : {}),
    ...(form.baseUrl.trim() ? { baseUrl: form.baseUrl.trim() } : {}),
    ...(form.defaultModel.trim() ? { defaultModel: form.defaultModel.trim() } : {}),
    ...(models.length ? { models } : {}),
  };
}

function ProvidersCard({ client, cacheKey, canManage }: { client: ApiClient; cacheKey: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const key = ["ai", cacheKey, "providers"];
  const providersQuery = useQuery({ queryKey: key, queryFn: () => client.aiProviders(), enabled: canManage });
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      queryClient.invalidateQueries({ queryKey: ["ai", cacheKey, "models"] }),
    ]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AiProvider | null>(null);
  const [form, setForm] = useState<ProviderForm>(EMPTY_PROVIDER_FORM);
  const set = (patch: Partial<ProviderForm>) => setForm((current) => ({ ...current, ...patch }));

  const save = useMutation({
    mutationFn: () => {
      const priority = Number(form.priority) || 0;
      if (editing) {
        return client.updateAiProvider(editing.id, {
          name: form.name.trim(),
          priority,
          config: providerConfig(form, editing.config),
          ...(form.secret ? { secret: form.secret } : {}),
        });
      }
      return client.createAiProvider({
        name: form.name.trim(),
        type: form.type,
        priority,
        secret: form.secret,
        config: providerConfig(form),
      });
    },
    onSuccess: async () => {
      closeModal();
      await invalidate();
    },
  });
  const toggle = useMutation({
    mutationFn: (provider: AiProvider) => client.updateAiProvider(provider.id, { enabled: !provider.enabled }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (provider: AiProvider) => client.removeAiProvider(provider.id),
    onSuccess: invalidate,
  });

  function openCreate() {
    save.reset();
    setEditing(null);
    setForm(EMPTY_PROVIDER_FORM);
    setModalOpen(true);
  }

  function openEdit(provider: AiProvider) {
    save.reset();
    setEditing(provider);
    setForm(providerFormFrom(provider));
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
    setForm(EMPTY_PROVIDER_FORM);
  }

  async function confirmRemove(provider: AiProvider) {
    const ok = await confirm({
      title: `Delete ${provider.name}?`,
      description: "Its API key is deleted too. Requests pinned to this provider will fail.",
      confirmLabel: "Delete provider",
    });
    if (ok) remove.mutate(provider);
  }

  if (!canManage) return null;
  const providers = providersQuery.data?.providers ?? [];
  const canSubmit = Boolean(form.name.trim()) && (editing !== null || Boolean(form.secret));

  return (
    <SectionCard
      action={
        <Button onPress={openCreate} size="sm">
          <PlusIcon className="size-4" /> Add provider
        </Button>
      }
      description={
        <>
          The tenant's own API keys, tried by priority (lowest first). Keys are encrypted and never shown again. Use a
          provider's name as a model prefix to pin it, for example <code>my-router/meta-llama/llama-4</code>.
        </>
      }
      title="AI providers"
    >
      <ErrorLine error={providersQuery.error ?? toggle.error ?? remove.error} />
      <ResourceTable
        actions={(provider) => [
          { label: "Edit", icon: <PencilIcon className="size-4" />, onSelect: () => openEdit(provider) },
          {
            label: provider.enabled ? "Disable" : "Enable",
            icon: <PowerIcon className="size-4" />,
            disabled: toggle.isPending,
            onSelect: () => toggle.mutate(provider),
          },
          {
            label: "Delete",
            icon: <Trash2Icon className="size-4" />,
            destructive: true,
            onSelect: () => void confirmRemove(provider),
          },
        ]}
        aria-label="AI providers"
        columns={[
          {
            id: "type",
            header: "Type",
            className: "w-[22%]",
            cell: (provider) => (
              <div className="grid min-w-0">
                <span className="truncate">{PROVIDER_TYPE_LABEL[provider.type] ?? provider.type}</span>
                {provider.config.baseUrl ? (
                  <span className="truncate text-xs text-muted-foreground">{provider.config.baseUrl}</span>
                ) : null}
              </div>
            ),
          },
          {
            id: "models",
            header: "Models",
            className: "w-[30%]",
            cell: (provider) => (
              <div className="grid min-w-0 text-xs">
                <span className="truncate">
                  {provider.config.models?.length ? provider.config.models.join(", ") : "Any"}
                </span>
                {provider.config.defaultModel ? (
                  <span className="truncate text-muted-foreground">Default: {provider.config.defaultModel}</span>
                ) : null}
              </div>
            ),
          },
          { id: "priority", header: "Priority", className: "w-24", align: "end", cell: (provider) => provider.priority },
          {
            id: "status",
            header: "Status",
            className: "w-28",
            cell: (provider) => (
              <Badge variant={provider.enabled ? "default" : "outline"}>
                {provider.enabled ? "Enabled" : "Disabled"}
              </Badge>
            ),
          },
        ]}
        empty={{
          title: "No AI providers yet",
          description: "Add an API key so this tenant can call models through the gateway.",
          action: (
            <Button onPress={openCreate} size="sm" variant="outline">
              <PlusIcon className="size-4" /> Add provider
            </Button>
          ),
        }}
        loading={providersQuery.isLoading}
        primary={{ id: "name", header: "Name", cell: (provider) => provider.name }}
        rowKey={(provider) => provider.id}
        rowLabel={(provider) => provider.name}
        rows={providers}
      />

      <FormModal
        canSubmit={canSubmit}
        description={PROVIDER_HINTS[form.type]}
        error={errorMessage(save.error)}
        onOpenChange={(next) => {
          if (!next) closeModal();
        }}
        onSubmit={() => save.mutate()}
        open={modalOpen}
        pending={save.isPending}
        size="lg"
        submitLabel={editing ? "Save changes" : "Add provider"}
        title={editing ? `Edit ${editing.name}` : "Add AI provider"}
      >
        <FormRow>
          <FormField htmlFor="ai-provider-name" label="Name" required>
            <Input
              autoFocus
              id="ai-provider-name"
              onChange={(event) => set({ name: event.target.value })}
              placeholder="claude-main"
              value={form.name}
            />
          </FormField>
          <FormField {...(editing ? { hint: "The type can't be changed after creation." } : {})} label="Type">
            <Select
              aria-label="Provider type"
              disabled={editing !== null}
              onValueChange={(value) => set({ type: value as AiProviderType })}
              options={PROVIDER_TYPES}
              value={form.type}
            />
          </FormField>
        </FormRow>
        <FormRow>
          <FormField hint="Lower is tried first." htmlFor="ai-provider-priority" label="Priority">
            <Input
              id="ai-provider-priority"
              inputMode="numeric"
              min={0}
              onChange={(event) => set({ priority: event.target.value })}
              type="number"
              value={form.priority}
            />
          </FormField>
          <FormField hint="Optional. Needed for self-hosted servers." htmlFor="ai-provider-base-url" label="Base URL">
            <Input
              id="ai-provider-base-url"
              onChange={(event) => set({ baseUrl: event.target.value })}
              placeholder="https://openrouter.ai/api/v1"
              type="url"
              value={form.baseUrl}
            />
          </FormField>
        </FormRow>
        <FormRow>
          <FormField hint="Optional, comma separated. Empty allows any." htmlFor="ai-provider-models" label="Allowed models">
            <Input
              id="ai-provider-models"
              onChange={(event) => set({ models: event.target.value })}
              value={form.models}
            />
          </FormField>
          <FormField hint="Optional." htmlFor="ai-provider-default-model" label="Default model">
            <Input
              id="ai-provider-default-model"
              onChange={(event) => set({ defaultModel: event.target.value })}
              value={form.defaultModel}
            />
          </FormField>
        </FormRow>
        <FormField
          hint={editing ? "Leave empty to keep the current key." : "Encrypted at rest and never shown again."}
          htmlFor="ai-provider-secret"
          label="API key"
          required={!editing}
        >
          <Input
            autoComplete="off"
            id="ai-provider-secret"
            onChange={(event) => set({ secret: event.target.value })}
            type="password"
            value={form.secret}
          />
        </FormField>
      </FormModal>
    </SectionCard>
  );
}

// -------------------------------------------------------------- playground

function PlaygroundCard({ client, cacheKey, canRun }: { client: ApiClient; cacheKey: string; canRun: boolean }) {
  const modelsQuery = useQuery({ queryKey: ["ai", cacheKey, "models"], queryFn: () => client.aiModels() });
  const [model, setModel] = useState("");
  const [system, setSystem] = useState("");
  const [prompt, setPrompt] = useState("");
  const [json, setJson] = useState(false);
  const [result, setResult] = useState<AiChatResult | null>(null);

  const chat = useMutation({
    mutationFn: () =>
      client.aiChat({
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(system.trim() ? { system } : {}),
        prompt,
        json,
      }),
    onSuccess: setResult,
  });

  const providers = modelsQuery.data?.providers ?? [];
  const suggestions = [
    ...(modelsQuery.data?.defaultModel ? [modelsQuery.data.defaultModel] : []),
    ...providers.flatMap((provider) => [
      ...(provider.defaultModel ? [`${provider.name}/${provider.defaultModel}`] : []),
      ...provider.models.map((item) => `${provider.name}/${item}`),
    ]),
  ];

  return (
    <SectionCard
      description={
        providers.length
          ? `Available: ${providers.map((provider) => `${provider.name} (${provider.source})`).join(", ")}`
          : "No AI providers are available to this tenant yet."
      }
      title="Try a prompt"
    >
      {!canRun ? (
        <Alert>
          <AlertDescription>
            This session can't call the AI gateway: it needs the ai:invoke scope or a tenant admin sign-in.
          </AlertDescription>
        </Alert>
      ) : null}
      <ErrorLine error={modelsQuery.error ?? chat.error} />
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canRun && prompt.trim() && !chat.isPending) chat.mutate();
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 [&>div:first-child]:min-w-[min(100%,16rem)] [&>div:first-child]:flex-1">
          <Input
            aria-label="Model"
            list="ai-model-suggestions"
            onChange={(event) => setModel(event.target.value)}
            placeholder={modelsQuery.data?.defaultModel ?? "Model, for example anthropic/claude-sonnet-5-5"}
            value={model}
          />
          <label className="flex shrink-0 items-center gap-2 text-sm">
            <input checked={json} onChange={(event) => setJson(event.target.checked)} type="checkbox" /> JSON output
          </label>
        </div>
        <datalist id="ai-model-suggestions">
          {suggestions.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
        <Textarea
          aria-label="System prompt"
          onChange={(event) => setSystem(event.target.value)}
          placeholder="System prompt (optional)"
          rows={2}
          value={system}
        />
        <Textarea
          aria-label="Prompt"
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Prompt"
          rows={4}
          value={prompt}
        />
        <div>
          <Button disabled={!canRun || !prompt.trim()} loading={chat.isPending} type="submit">
            <SendIcon className="size-4" /> {chat.isPending ? "Running..." : "Run prompt"}
          </Button>
        </div>
      </form>
      {result ? (
        <div className="grid gap-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="outline">{result.providerName}</Badge>
            <span>{result.model}</span>
            <span>
              {number.format(result.usage.inputTokens)} in / {number.format(result.usage.outputTokens)} out
            </span>
            <span>{result.latencyMs} ms</span>
            {result.costUsd !== null ? <span>${result.costUsd.toFixed(6)}</span> : null}
            {result.attempts.length ? <span>{result.attempts.length} fallback(s)</span> : null}
          </div>
          <pre className="max-h-96 overflow-auto text-sm whitespace-pre-wrap">
            {result.json !== undefined ? JSON.stringify(result.json, null, 2) : result.text}
          </pre>
        </div>
      ) : null}
    </SectionCard>
  );
}

// ------------------------------------------------------------------- usage

function UsageCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const usageQuery = useQuery({ queryKey: ["usage", cacheKey], queryFn: () => client.usageReport(30) });
  const usage = usageQuery.data;
  return (
    <SectionCard
      description={
        usage
          ? usage.aiTokens.limit > 0
            ? `AI tokens in the current 24h window: ${number.format(usage.aiTokens.used)} of ${number.format(usage.aiTokens.limit)}`
            : `AI tokens in the current 24h window: ${number.format(usage.aiTokens.used)} (no cap)`
          : "Emails, AI calls, tasks and workflow runs."
      }
      title="Usage, last 30 days"
    >
      <ErrorLine error={usageQuery.error} />
      <ResourceTable
        aria-label="Usage, last 30 days"
        columns={[
          { id: "provider", header: "Provider", cell: (row) => row.provider ?? <Dim>None</Dim> },
          {
            id: "model",
            header: "Model",
            className: "w-[24%]",
            cell: (row) => (row.model ? <span className="text-xs">{row.model}</span> : <Dim>None</Dim>),
          },
          { id: "units", header: "Units", align: "end", cell: (row) => number.format(row.units) },
          { id: "failures", header: "Failures", align: "end", cell: (row) => number.format(row.failures) },
          {
            id: "tokens",
            header: "Tokens",
            align: "end",
            cell: (row) => number.format(row.inputTokens + row.outputTokens),
          },
          {
            id: "cost",
            header: "Cost",
            align: "end",
            cell: (row) => (row.costUsd ? `$${row.costUsd.toFixed(4)}` : <Dim>None</Dim>),
          },
        ]}
        empty={{
          title: "No usage recorded yet",
          description: "Calls through the AI gateway show up here. Try a prompt above to make the first one.",
        }}
        loading={usageQuery.isLoading}
        primary={{ id: "kind", header: "Kind", className: "w-28", cell: (row) => row.kind }}
        rowKey={(row) => `${row.kind}-${row.provider}-${row.model}`}
        rows={usage?.rows ?? []}
      />
    </SectionCard>
  );
}

export function AiPage({ client, session, cacheKey }: { client: ApiClient; session: AuthSession; cacheKey: string }) {
  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>Select or create a tenant first.</AlertDescription>
      </Alert>
    );
  }
  const admin = isTenantAdmin(session);
  const canRun = canUseScope(session, "ai:invoke");
  return (
    <div className="grid gap-4">
      <PlaygroundCard cacheKey={cacheKey} canRun={canRun} client={client} />
      <ProvidersCard cacheKey={cacheKey} canManage={admin} client={client} />
      <UsageCard cacheKey={cacheKey} client={client} />
    </div>
  );
}
