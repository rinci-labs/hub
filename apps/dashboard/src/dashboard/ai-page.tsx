import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, SendIcon, Trash2Icon } from "lucide-react";
import type { AiChatResult, AiProvider, AiProviderType, ApiClient, AuthSession } from "../api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const selectClass =
  "h-9 rounded-md border border-input bg-transparent px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function ErrorLine({ error }: { error: unknown }) {
  if (!(error instanceof Error)) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

export function EmptyRow({ columns, children }: { columns: number; children: React.ReactNode }) {
  return (
    <TableRow>
      <TableCell className="py-6 text-center text-sm text-muted-foreground" colSpan={columns}>
        {children}
      </TableCell>
    </TableRow>
  );
}

export function isTenantAdmin(session: AuthSession): boolean {
  return session.platformAdmin || session.tenant?.role === "owner" || session.tenant?.role === "admin";
}

/** Mirrors the API: keys need the scope; dashboard (SSO) sessions need tenant admin. */
export function canUseScope(session: AuthSession, scope: string): boolean {
  if (session.scopes.includes("*") || session.scopes.includes(scope)) return true;
  return session.method === "sso_header" && isTenantAdmin(session);
}

const number = new Intl.NumberFormat();

// --------------------------------------------------------------- providers

const PROVIDER_HINTS: Record<AiProviderType, string> = {
  anthropic: "Claude via the Anthropic API",
  openai: "OpenAI or any OpenAI-compatible server (OpenRouter, Groq, vLLM, Ollama) via base URL",
  gemini: "Google Gemini API",
};

function ProvidersCard({ client, cacheKey, canManage }: { client: ApiClient; cacheKey: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const key = ["ai", cacheKey, "providers"];
  const providersQuery = useQuery({ queryKey: key, queryFn: () => client.aiProviders(), enabled: canManage });
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      queryClient.invalidateQueries({ queryKey: ["ai", cacheKey, "models"] }),
    ]);
  const [form, setForm] = useState({
    name: "",
    type: "anthropic" as AiProviderType,
    baseUrl: "",
    models: "",
    defaultModel: "",
    priority: "0",
    secret: "",
  });

  const create = useMutation({
    mutationFn: () =>
      client.createAiProvider({
        name: form.name.trim(),
        type: form.type,
        priority: Number(form.priority) || 0,
        secret: form.secret,
        config: {
          ...(form.baseUrl.trim() ? { baseUrl: form.baseUrl.trim() } : {}),
          ...(form.defaultModel.trim() ? { defaultModel: form.defaultModel.trim() } : {}),
          ...(form.models.trim()
            ? { models: form.models.split(",").map((model) => model.trim()).filter(Boolean) }
            : {}),
        },
      }),
    onSuccess: async () => {
      setForm((current) => ({ ...current, name: "", secret: "", models: "", defaultModel: "", baseUrl: "" }));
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

  if (!canManage) return null;
  const providers = providersQuery.data?.providers ?? [];

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>AI providers</CardTitle>
        <CardDescription>
          The tenant's own API keys, tried by priority (lowest first). Keys are encrypted and never shown again.
          Use a provider's name as a model prefix to pin it, e.g. <code>my-router/meta-llama/llama-4</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ErrorLine error={providersQuery.error ?? create.error ?? toggle.error ?? remove.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Models</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {providers.length === 0 ? (
              <EmptyRow columns={6}>No AI providers yet.</EmptyRow>
            ) : (
              providers.map((provider) => (
                <TableRow key={provider.id}>
                  <TableCell className="font-medium">{provider.name}</TableCell>
                  <TableCell>
                    {provider.type}
                    {provider.config.baseUrl ? (
                      <div className="text-xs text-muted-foreground">{provider.config.baseUrl}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-xs">
                    {provider.config.models?.length ? provider.config.models.join(", ") : "any"}
                    {provider.config.defaultModel ? (
                      <div className="text-muted-foreground">default: {provider.config.defaultModel}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>{provider.priority}</TableCell>
                  <TableCell>
                    <Badge variant={provider.enabled ? "default" : "outline"}>
                      {provider.enabled ? "enabled" : "disabled"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => toggle.mutate(provider)}>
                        {provider.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        aria-label={`Delete ${provider.name}`}
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          if (window.confirm(`Delete AI provider ${provider.name}?`)) remove.mutate(provider);
                        }}
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        <form
          className="grid gap-2 md:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <Input
            placeholder="Name (e.g. claude-main)"
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
          <select
            className={selectClass}
            title={PROVIDER_HINTS[form.type]}
            value={form.type}
            onChange={(event) => setForm({ ...form, type: event.target.value as AiProviderType })}
          >
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI-compatible</option>
            <option value="gemini">Gemini</option>
          </select>
          <Input
            placeholder="Priority"
            type="number"
            min={0}
            value={form.priority}
            onChange={(event) => setForm({ ...form, priority: event.target.value })}
          />
          <Input
            placeholder="Base URL (optional)"
            value={form.baseUrl}
            onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
          />
          <Input
            placeholder="Allowed models, comma separated (optional)"
            value={form.models}
            onChange={(event) => setForm({ ...form, models: event.target.value })}
          />
          <Input
            placeholder="Default model (optional)"
            value={form.defaultModel}
            onChange={(event) => setForm({ ...form, defaultModel: event.target.value })}
          />
          <Input
            autoComplete="off"
            className="md:col-span-2"
            placeholder="API key"
            required
            type="password"
            value={form.secret}
            onChange={(event) => setForm({ ...form, secret: event.target.value })}
          />
          <Button disabled={create.isPending} type="submit">
            <PlusIcon className="size-4" /> Add provider
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">{PROVIDER_HINTS[form.type]}</p>
      </CardContent>
    </Card>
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
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Playground</CardTitle>
        <CardDescription>
          {providers.length
            ? `Available: ${providers.map((provider) => `${provider.name} (${provider.source})`).join(", ")}`
            : "No AI providers are available to this tenant yet."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {!canRun ? (
          <Alert>
            <AlertDescription>
              This session can't call the AI gateway: it needs the ai:invoke scope or a tenant admin sign-in.
            </AlertDescription>
          </Alert>
        ) : null}
        <ErrorLine error={modelsQuery.error ?? chat.error} />
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            chat.mutate();
          }}
        >
          <div className="grid gap-2 md:grid-cols-[1fr_auto]">
            <Input
              list="ai-model-suggestions"
              placeholder={modelsQuery.data?.defaultModel ?? "Model, e.g. anthropic/claude-sonnet-5-5"}
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <input checked={json} type="checkbox" onChange={(event) => setJson(event.target.checked)} /> JSON output
            </label>
          </div>
          <datalist id="ai-model-suggestions">
            {suggestions.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <Textarea
            placeholder="System prompt (optional)"
            rows={2}
            value={system}
            onChange={(event) => setSystem(event.target.value)}
          />
          <Textarea
            placeholder="Prompt"
            required
            rows={4}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div>
            <Button disabled={!canRun || chat.isPending || !prompt.trim()} type="submit">
              <SendIcon className="size-4" /> {chat.isPending ? "Running…" : "Run"}
            </Button>
          </div>
        </form>
        {result ? (
          <div className="grid gap-2 rounded-md border p-3">
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">{result.providerName}</Badge>
              <span>{result.model}</span>
              <span>
                {number.format(result.usage.inputTokens)} in / {number.format(result.usage.outputTokens)} out
              </span>
              <span>{result.latencyMs} ms</span>
              {result.costUsd !== null ? <span>${result.costUsd.toFixed(6)}</span> : null}
              {result.attempts.length ? <span>{result.attempts.length} fallback(s)</span> : null}
            </div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-sm">
              {result.json !== undefined ? JSON.stringify(result.json, null, 2) : result.text}
            </pre>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------- usage

function UsageCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const usageQuery = useQuery({ queryKey: ["usage", cacheKey], queryFn: () => client.usageReport(30) });
  const usage = usageQuery.data;
  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Usage, last 30 days</CardTitle>
        <CardDescription>
          {usage
            ? usage.aiTokens.limit > 0
              ? `AI tokens in the current 24h window: ${number.format(usage.aiTokens.used)} of ${number.format(usage.aiTokens.limit)}`
              : `AI tokens in the current 24h window: ${number.format(usage.aiTokens.used)} (no cap)`
            : "Emails, AI calls, tasks and workflow runs."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ErrorLine error={usageQuery.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kind</TableHead>
              <TableHead>Provider</TableHead>
              <TableHead>Model</TableHead>
              <TableHead className="text-right">Units</TableHead>
              <TableHead className="text-right">Failures</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(usage?.rows ?? []).length === 0 ? (
              <EmptyRow columns={7}>No usage recorded yet.</EmptyRow>
            ) : (
              usage?.rows.map((row) => (
                <TableRow key={`${row.kind}-${row.provider}-${row.model}`}>
                  <TableCell>{row.kind}</TableCell>
                  <TableCell>{row.provider ?? "—"}</TableCell>
                  <TableCell className="text-xs">{row.model ?? "—"}</TableCell>
                  <TableCell className="text-right">{number.format(row.units)}</TableCell>
                  <TableCell className="text-right">{number.format(row.failures)}</TableCell>
                  <TableCell className="text-right">{number.format(row.inputTokens + row.outputTokens)}</TableCell>
                  <TableCell className="text-right">{row.costUsd ? `$${row.costUsd.toFixed(4)}` : "—"}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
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
