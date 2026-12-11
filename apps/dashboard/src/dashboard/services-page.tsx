import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  Trash2Icon,
} from "lucide-react";

import {
  defaultApiBase,
  type ApiClient,
  type AuthSession,
  type ServiceAccount,
  type ServiceAccountConfig,
  type ServiceAuthType,
  type ServiceCallResult,
  type ServicePreset,
} from "../api";
import { FormField, FormModal, FormRow, ResourceTable, SectionCard, useConfirm, type RowAction } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { canUseScope, isTenantAdmin } from "./ai-page";

// ----------------------------------------------------------------- helpers

const CUSTOM = "__custom__";
const RESERVED_SLUGS = new Set(["accounts", "catalog"]);
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const AUTH_LABELS: Record<ServiceAuthType, string> = {
  bearer: "Bearer token",
  header: "Header",
  query: "Query parameter",
  basic: "Basic auth",
};

const AUTH_OPTIONS = (Object.keys(AUTH_LABELS) as ServiceAuthType[]).map((value) => ({
  value,
  label: AUTH_LABELS[value],
}));

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function errorText(error: unknown): string | null {
  return error instanceof Error ? error.message : null;
}

function ErrorLine({ error }: { error: unknown }) {
  const message = errorText(error);
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function gatewayBase(): string {
  return `${defaultApiBase.replace(/\/$/, "")}/api/services`;
}

/** Select value for "use the preset's auth": Rinci UI's Select treats "" as no selection. */
const PRESET_AUTH = "preset";

function authSummary(authType: ServiceAuthType, authName: string | undefined): string {
  if ((authType === "header" || authType === "query") && authName) return `${AUTH_LABELS[authType]}: ${authName}`;
  return AUTH_LABELS[authType];
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={label}
      onPress={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        });
      }}
      size="icon-sm"
      variant="ghost"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/** A monospace block with a copy button in its corner. */
function CodeBlock({ value, label }: { value: string; label: string }) {
  return (
    <div className="relative min-w-0 rounded-lg border bg-muted/30">
      <pre className="overflow-x-auto p-3 pr-11 font-mono text-xs leading-relaxed whitespace-pre">{value}</pre>
      <div className="absolute top-1.5 right-1.5">
        <CopyButton label={label} value={value} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ header

function GatewayCard() {
  const base = gatewayBase();
  const curl = [
    `curl -X POST "${base}/tavily/search" \\`,
    `  -H "Authorization: Bearer $HUB_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"query": "latest AI news"}'`,
  ].join("\n");

  return (
    <SectionCard
      description="Call outside APIs with your hub key: the gateway adds the right account's credentials and moves to the next account when one is rate limited, out of credit or failing."
      title="Service gateway"
    >
      <div className="grid gap-1.5">
        <p className="text-xs font-medium text-dim">Endpoint</p>
        <CodeBlock label="Copy endpoint" value={`${base}/<service>/<path>`} />
      </div>
      <div className="grid gap-1.5">
        <p className="text-xs font-medium text-dim">Example: a Tavily search</p>
        <CodeBlock label="Copy curl example" value={curl} />
        <p className="text-xs text-dim">
          Method, query, body and headers pass through. Responses carry <code>x-hub-service-account</code> (the account
          used) and <code>x-hub-attempts</code>. API keys need the <code>services:invoke</code> scope.
        </p>
      </div>
    </SectionCard>
  );
}

// ------------------------------------------------------------ account form

type AccountForm = {
  preset: string;
  service: string;
  name: string;
  priority: string;
  enabled: boolean;
  secret: string;
  baseUrl: string;
  /** Empty means "use the preset's". */
  authType: ServiceAuthType | "";
  authName: string;
};

function emptyForm(presets: ServicePreset[]): AccountForm {
  return {
    preset: presets[0]?.id ?? CUSTOM,
    service: "",
    name: "",
    priority: "0",
    enabled: true,
    secret: "",
    baseUrl: "",
    authType: "",
    authName: "",
  };
}

function formFromAccount(account: ServiceAccount, presets: ServicePreset[]): AccountForm {
  const isPreset = presets.some((preset) => preset.id === account.service);
  return {
    preset: isPreset ? account.service : CUSTOM,
    service: account.service,
    name: account.name,
    priority: String(account.priority),
    enabled: account.enabled,
    secret: "",
    baseUrl: account.config.baseUrl ?? (isPreset ? "" : (account.baseUrl ?? "")),
    authType: account.config.authType ?? (isPreset ? "" : account.authType),
    authName: account.config.authName ?? "",
  };
}

function validate(form: AccountForm, preset: ServicePreset | undefined, editing: boolean): Record<string, string> {
  const errors: Record<string, string> = {};
  const custom = !preset;
  if (custom && !editing) {
    const slug = form.service.trim();
    if (!slug) errors.service = "Enter a service slug.";
    else if (slug.length > 40) errors.service = "Use at most 40 characters.";
    else if (!SLUG_PATTERN.test(slug)) errors.service = "Lowercase letters, digits and dashes; start with a letter or digit.";
    else if (RESERVED_SLUGS.has(slug)) errors.service = `"${slug}" is reserved.`;
  }
  const name = form.name.trim();
  if (!name) errors.name = "Enter a name.";
  else if (name.length > 60) errors.name = "Use at most 60 characters.";
  const priority = Number(form.priority);
  if (form.priority.trim() === "" || !Number.isInteger(priority) || priority < 0 || priority > 1000)
    errors.priority = "A whole number from 0 to 1000.";
  if (!editing && !form.secret) errors.secret = "Enter the API key.";
  const baseUrl = form.baseUrl.trim();
  if (custom && !baseUrl) errors.baseUrl = "Enter the API's base URL.";
  else if (baseUrl && !/^https?:\/\/\S+$/i.test(baseUrl)) errors.baseUrl = "Use a full http(s) URL.";
  const authType = form.authType || preset?.authType || "bearer";
  const authName = form.authName.trim() || (form.authType ? "" : (preset?.authName ?? ""));
  if ((authType === "header" || authType === "query") && !authName)
    errors.authName = authType === "header" ? "Enter the header name." : "Enter the parameter name.";
  return errors;
}

function buildConfig(form: AccountForm): ServiceAccountConfig {
  return {
    ...(form.baseUrl.trim() ? { baseUrl: form.baseUrl.trim() } : {}),
    ...(form.authType ? { authType: form.authType } : {}),
    ...(form.authName.trim() ? { authName: form.authName.trim() } : {}),
  };
}

function AccountModal({
  open,
  onOpenChange,
  account,
  presets,
  client,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The account to edit; null to add one. */
  account: ServiceAccount | null;
  presets: ServicePreset[];
  client: ApiClient;
  onSaved: () => Promise<unknown>;
}) {
  const editing = account !== null;
  const [form, setForm] = useState<AccountForm>(() =>
    account ? formFromAccount(account, presets) : emptyForm(presets),
  );
  const [showAdvanced, setShowAdvanced] = useState(
    () => account !== null && Boolean(account.config.baseUrl || account.config.authType || account.config.authName),
  );
  const [touched, setTouched] = useState(false);

  const preset = form.preset === CUSTOM ? undefined : presets.find((item) => item.id === form.preset);
  const errors = validate(form, preset, editing);
  const shown = touched ? errors : {};
  const effectiveAuth = form.authType || preset?.authType || "bearer";
  const set = <K extends keyof AccountForm>(key: K, value: AccountForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const common = {
        name: form.name.trim(),
        priority: Number(form.priority),
        enabled: form.enabled,
        config: buildConfig(form),
      };
      if (account) {
        return client.updateServiceAccount(account.id, { ...common, ...(form.secret ? { secret: form.secret } : {}) });
      }
      return client.createServiceAccount({
        ...common,
        service: preset ? preset.id : form.service.trim(),
        secret: form.secret,
      });
    },
    onSuccess: async () => {
      await onSaved();
      onOpenChange(false);
    },
  });

  const serviceOptions = [
    ...presets.map((item) => ({ value: item.id, label: item.label })),
    { value: CUSTOM, label: "Custom service" },
  ];
  const authOptions = preset
    ? [{ value: PRESET_AUTH, label: `Preset default (${AUTH_LABELS[preset.authType]})` }, ...AUTH_OPTIONS]
    : AUTH_OPTIONS;
  const overrides = (
    <>
      <FormField
        error={shown.baseUrl}
        hint={preset ? "Leave empty to use the preset's URL." : "Paths you call are appended to it."}
        htmlFor="service-base-url"
        label="Base URL"
        required={!preset}
      >
        <Input
          aria-invalid={Boolean(shown.baseUrl)}
          id="service-base-url"
          onChange={(event) => set("baseUrl", event.target.value)}
          placeholder={preset?.baseUrl ?? "https://api.example.com/v1"}
          value={form.baseUrl}
        />
      </FormField>
      <FormRow>
        <FormField label="Auth">
          <Select
            aria-label="Auth type"
            onValueChange={(value) => set("authType", value === PRESET_AUTH ? "" : (value as AccountForm["authType"]))}
            options={authOptions}
            value={form.authType || (preset ? PRESET_AUTH : "bearer")}
          />
        </FormField>
        {effectiveAuth === "header" || effectiveAuth === "query" ? (
          <FormField
            error={shown.authName}
            htmlFor="service-auth-name"
            label={effectiveAuth === "header" ? "Header name" : "Parameter name"}
            required={!preset?.authName || Boolean(form.authType)}
          >
            <Input
              aria-invalid={Boolean(shown.authName)}
              id="service-auth-name"
              onChange={(event) => set("authName", event.target.value)}
              placeholder={
                (!form.authType && preset?.authName) || (effectiveAuth === "header" ? "x-api-key" : "api_key")
              }
              value={form.authName}
            />
          </FormField>
        ) : null}
      </FormRow>
    </>
  );

  return (
    <FormModal
      description={
        editing
          ? "Change how this account is used. The stored key stays unless you enter a new one."
          : "Accounts of the same service are tried by priority; the next one takes over when a call fails."
      }
      error={errorText(save.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(errors).length === 0) save.mutate();
      }}
      open={open}
      pending={save.isPending}
      submitLabel={editing ? "Save changes" : "Add account"}
      title={editing ? `Edit ${account.name}` : "Add service account"}
    >
      {editing ? (
        <FormField label="Service">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="font-medium">{preset?.label ?? account.service}</span>
            <code className="truncate text-xs text-dim">{account.service}</code>
          </div>
        </FormField>
      ) : (
        <FormField
          hint={
            preset ? (
              <span>
                {preset.description}{" "}
                <a className="inline-flex items-center gap-0.5 underline" href={preset.docsUrl} rel="noreferrer" target="_blank">
                  Docs <ExternalLinkIcon className="size-3" />
                </a>
              </span>
            ) : (
              "Any HTTP API: give it a slug, a base URL and how the key is sent."
            )
          }
          label="Service"
        >
          <Select
            aria-label="Service"
            onValueChange={(value) => set("preset", value)}
            options={serviceOptions}
            value={form.preset}
          />
        </FormField>
      )}

      {!preset && !editing ? (
        <FormField
          error={shown.service}
          hint={
            <>
              Called as <code>/api/services/{form.service.trim() || "<slug>"}/...</code>
            </>
          }
          htmlFor="service-slug"
          label="Service slug"
          required
        >
          <Input
            aria-invalid={Boolean(shown.service)}
            autoComplete="off"
            id="service-slug"
            maxLength={40}
            onChange={(event) => set("service", event.target.value.toLowerCase())}
            placeholder="my-api"
            value={form.service}
          />
        </FormField>
      ) : null}

      {/* A custom service's own settings sit with its slug. */}
      {preset ? null : overrides}

      <FormRow>
        <FormField error={shown.name} htmlFor="service-name" label="Name" required>
          <Input
            aria-invalid={Boolean(shown.name)}
            autoComplete="off"
            id="service-name"
            maxLength={60}
            onChange={(event) => set("name", event.target.value)}
            placeholder={`${preset?.id ?? (form.service.trim() || "service")}-main`}
            value={form.name}
          />
        </FormField>
        <FormField error={shown.priority} hint="Lower runs first. Equal priorities take turns." htmlFor="service-priority" label="Priority">
          <Input
            aria-invalid={Boolean(shown.priority)}
            id="service-priority"
            inputMode="numeric"
            max={1000}
            min={0}
            onChange={(event) => set("priority", event.target.value)}
            type="number"
            value={form.priority}
          />
        </FormField>
      </FormRow>

      <FormField
        error={shown.secret}
        hint={
          editing
            ? "Leave empty to keep the current key."
            : effectiveAuth === "basic"
              ? "For basic auth, enter user:password. Stored encrypted and never shown again."
              : "Stored encrypted and never shown again."
        }
        htmlFor="service-secret"
        label="API key"
        required={!editing}
      >
        <Input
          aria-invalid={Boolean(shown.secret)}
          autoComplete="new-password"
          id="service-secret"
          onChange={(event) => set("secret", event.target.value)}
          placeholder={editing ? "Unchanged" : undefined}
          type="password"
          value={form.secret}
        />
      </FormField>

      {preset ? (
        <div className="grid gap-4">
          <Button
            className="w-fit px-0 text-dim"
            onPress={() => setShowAdvanced((value) => !value)}
            size="sm"
            type="button"
            variant="link"
          >
            {showAdvanced ? <ChevronDownIcon /> : <ChevronRightIcon />}
            Override base URL or auth
          </Button>
          {showAdvanced ? overrides : null}
        </div>
      ) : null}

      <label className="flex items-center gap-2 border-t pt-4 text-sm">
        <Checkbox aria-label="Enabled" checked={form.enabled} onCheckedChange={(value) => set("enabled", value)} />
        Enabled
      </label>
    </FormModal>
  );
}

// ---------------------------------------------------------------- accounts

function AccountsCard({
  accounts,
  presets,
  loading,
  error,
  canManage,
  client,
  invalidate,
}: {
  accounts: ServiceAccount[];
  presets: ServicePreset[];
  loading: boolean;
  error: unknown;
  canManage: boolean;
  client: ApiClient;
  invalidate: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const [modal, setModal] = useState<{ account: ServiceAccount | null; key: number } | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const toggle = useMutation({
    mutationFn: (account: ServiceAccount) => client.updateServiceAccount(account.id, { enabled: !account.enabled }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (account: ServiceAccount) => client.removeServiceAccount(account.id),
    onSuccess: invalidate,
  });

  const presetLabel = (service: string) => presets.find((preset) => preset.id === service)?.label;
  const rows = useMemo(
    () =>
      [...accounts].sort(
        (a, b) => a.service.localeCompare(b.service) || a.priority - b.priority || a.name.localeCompare(b.name),
      ),
    [accounts],
  );

  function openModal(account: ServiceAccount | null) {
    setModal({ account, key: Date.now() });
    setModalOpen(true);
  }

  const addButton = canManage ? (
    <Button onPress={() => openModal(null)} size="sm">
      <PlusIcon /> Add account
    </Button>
  ) : null;

  const actions = (account: ServiceAccount): RowAction[] => [
    { label: "Edit", icon: <PencilIcon />, onSelect: () => openModal(account) },
    {
      label: account.enabled ? "Disable" : "Enable",
      icon: account.enabled ? <PauseIcon /> : <PlayIcon />,
      onSelect: () => toggle.mutate(account),
    },
    {
      label: "Delete",
      icon: <Trash2Icon />,
      destructive: true,
      onSelect: () => {
        void confirm({
          title: `Delete ${account.name}?`,
          description: `Calls to ${account.service} stop using this account and its stored key is removed. This cannot be undone.`,
          confirmLabel: "Delete account",
        }).then((ok) => {
          if (ok) remove.mutate(account);
        });
      },
    },
  ];

  return (
    <SectionCard
      action={addButton}
      description={
        canManage
          ? "Your own keys per service, tried by priority (lowest first). Keys are encrypted and never shown again."
          : "Your own keys per service, tried by priority. Only tenant admins can change them."
      }
      title="Accounts"
    >
      <ErrorLine error={error ?? toggle.error ?? remove.error} />
      <ResourceTable
        actions={canManage ? actions : undefined}
        aria-label="Service accounts"
        columns={[
          {
            id: "service",
            header: "Service",
            className: "w-[22%]",
            cell: (account) => (
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate">{presetLabel(account.service) ?? account.service}</span>
                {presetLabel(account.service) ? null : (
                  <Badge className="normal-case" variant="outline">
                    custom
                  </Badge>
                )}
              </span>
            ),
          },
          {
            id: "priority",
            header: "Priority",
            className: "w-[11%]",
            cell: (account) => <span className="tabular-nums">{account.priority}</span>,
          },
          {
            id: "auth",
            header: "Auth",
            className: "w-[20%]",
            cell: (account) => (
              <span className="text-dim">{authSummary(account.authType, account.config.authName)}</span>
            ),
          },
          {
            id: "status",
            header: "Status",
            className: "w-[13%]",
            cell: (account) => (
              <Badge variant={account.enabled ? "success" : "outline"}>
                {account.enabled ? "Enabled" : "Disabled"}
              </Badge>
            ),
          },
          {
            id: "created",
            header: "Created",
            className: "w-[14%]",
            hideOnCard: true,
            cell: (account) => <span className="text-dim">{dateFormat.format(new Date(account.createdAt))}</span>,
          },
        ]}
        empty={{
          title: "No service accounts yet",
          description:
            "Add one or more accounts per service and the gateway uses them in priority order. When an account is rate limited, out of credit or failing, the next one takes the call.",
          action: addButton,
        }}
        loading={loading}
        primary={{
          id: "name",
          header: "Name",
          cell: (account) => (
            <span className="grid min-w-0">
              <span className="truncate">{account.name}</span>
              {account.baseUrl ? (
                <span className="truncate text-xs font-normal text-dim">{account.baseUrl}</span>
              ) : null}
            </span>
          ),
        }}
        rowKey={(account) => account.id}
        rowLabel={(account) => account.name}
        rows={rows}
      />
      {modal ? (
        <AccountModal
          account={modal.account}
          client={client}
          key={modal.key}
          onOpenChange={setModalOpen}
          onSaved={invalidate}
          open={modalOpen}
          presets={presets}
        />
      ) : null}
    </SectionCard>
  );
}

// -------------------------------------------------------------- playground

function prettyBody(result: ServiceCallResult): string {
  const type = result.headers["content-type"] ?? "";
  const text = result.body;
  if (type.includes("json") || /^\s*[[{]/.test(text)) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }
  return text;
}

function statusVariant(status: number): "success" | "warning" | "destructive" {
  if (status >= 200 && status < 300) return "success";
  if (status >= 500 || status === 429 || status < 200) return "destructive";
  return "warning";
}

function PlaygroundCard({
  client,
  accounts,
  presets,
  canRun,
}: {
  client: ApiClient;
  accounts: ServiceAccount[];
  presets: ServicePreset[];
  canRun: boolean;
}) {
  const services = useMemo(() => [...new Set(accounts.map((account) => account.service))].sort(), [accounts]);
  const [service, setService] = useState("");
  const [method, setMethod] = useState("POST");
  const [path, setPath] = useState("");
  const [body, setBody] = useState("");
  const [result, setResult] = useState<ServiceCallResult | null>(null);
  const [bodyError, setBodyError] = useState<string | null>(null);

  const activeService = services.includes(service) ? service : (services[0] ?? "");
  const withBody = method !== "GET";

  const call = useMutation({
    mutationFn: () =>
      client.callService({
        service: activeService,
        method,
        path,
        ...(withBody && body.trim() ? { body } : {}),
      }),
    onSuccess: setResult,
    onMutate: () => setResult(null),
  });

  function run() {
    if (withBody && body.trim()) {
      try {
        JSON.parse(body);
      } catch {
        setBodyError("The body is not valid JSON.");
        return;
      }
    }
    setBodyError(null);
    call.mutate();
  }

  const label = (slug: string) => presets.find((preset) => preset.id === slug)?.label ?? slug;
  const disabled = !canRun || !activeService;

  return (
    <SectionCard
      description={
        services.length
          ? "Send a request through the gateway with this tenant's accounts and see which one answered."
          : "Add an account first, then try a request here."
      }
      title="Try a request"
    >
      {!canRun ? (
        <Alert>
          <AlertDescription>
            This session cannot call the gateway: it needs the services:invoke scope or a tenant admin sign-in.
          </AlertDescription>
        </Alert>
      ) : null}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled) run();
        }}
      >
        {/* Service and Method share a row from a medium width, Path gets its
            own full row until the card is wide enough for all three; phones
            stack them. Sized by the card, not the window. */}
        <div className="@container/try">
          <div className="grid gap-3 @md/try:grid-cols-[minmax(0,1fr)_8.5rem] @4xl/try:grid-cols-[minmax(0,14rem)_8.5rem_minmax(0,1fr)]">
            <FormField label="Service">
              <Select
                aria-label="Service"
                disabled={!services.length}
                onValueChange={setService}
                options={services.map((slug) => ({ value: slug, label: label(slug) }))}
                placeholder="No accounts"
                value={activeService}
              />
            </FormField>
            <FormField label="Method">
              <Select
                aria-label="Method"
                onValueChange={setMethod}
                options={METHODS.map((value) => ({ value, label: value }))}
                value={method}
              />
            </FormField>
            <FormField
              className="@md/try:col-span-2 @4xl/try:col-span-1"
              hint="The path on the service's API, after its base URL."
              htmlFor="service-path"
              label="Path"
            >
              <Input
                autoComplete="off"
                className="font-mono text-xs"
                id="service-path"
                onChange={(event) => setPath(event.target.value)}
                placeholder="search?q=example"
                startAdornment={`/${activeService || "service"}/`}
                value={path}
              />
            </FormField>
          </div>
        </div>
        {withBody ? (
          <FormField error={bodyError} hint="Optional. Sent as application/json." htmlFor="service-body" label="JSON body">
            <Textarea
              className="font-mono text-xs"
              id="service-body"
              onChange={(event) => {
                setBody(event.target.value);
                setBodyError(null);
              }}
              placeholder={'{\n  "query": "latest AI news"\n}'}
              rows={5}
              value={body}
            />
          </FormField>
        ) : null}
        <div>
          <Button disabled={disabled} loading={call.isPending} type="submit">
            <SendIcon /> {call.isPending ? "Sending..." : "Send request"}
          </Button>
        </div>
      </form>
      <ErrorLine error={call.error} />
      {result ? (
        <div className="grid min-w-0 gap-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-dim">
            <Badge variant={statusVariant(result.status)}>
              {result.status} {result.statusText}
            </Badge>
            <span>
              Account <span className="font-medium text-paper">{result.account ?? "none"}</span>
            </span>
            {result.attempts !== null ? (
              <span>
                {result.attempts} {result.attempts === 1 ? "attempt" : "attempts"}
              </span>
            ) : null}
            <span className="tabular-nums">{result.durationMs} ms</span>
            {result.headers["content-type"] ? (
              <span className="truncate font-mono">{result.headers["content-type"].split(";")[0]}</span>
            ) : null}
            <span className="ml-auto">
              <CopyButton label="Copy response body" value={result.body} />
            </span>
          </div>
          <pre className="max-h-[28rem] min-w-0 overflow-auto rounded-md bg-muted/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
            {result.body ? prettyBody(result) : "(empty body)"}
          </pre>
        </div>
      ) : null}
    </SectionCard>
  );
}

// -------------------------------------------------------------------- page

export function ServicesPage({
  cacheKey,
  client,
  session,
}: {
  cacheKey: string;
  client: ApiClient;
  session: AuthSession;
}) {
  const queryClient = useQueryClient();
  const accountsKey = ["services", cacheKey, "accounts"];
  const catalogQuery = useQuery({
    queryKey: ["services", cacheKey, "catalog"],
    queryFn: () => client.serviceCatalog(),
    staleTime: 60 * 60 * 1000,
    enabled: Boolean(session.tenant),
  });
  const accountsQuery = useQuery({
    queryKey: accountsKey,
    queryFn: () => client.serviceAccounts(),
    enabled: Boolean(session.tenant),
  });

  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>Select or create a tenant first.</AlertDescription>
      </Alert>
    );
  }

  const admin = isTenantAdmin(session);
  const canRun = canUseScope(session, "services:invoke");
  const presets = catalogQuery.data?.services ?? [];
  const accounts = accountsQuery.data?.accounts ?? [];
  const invalidate = () => queryClient.invalidateQueries({ queryKey: accountsKey });

  return (
    <div className="grid min-w-0 gap-4">
      <GatewayCard />
      <AccountsCard
        accounts={accounts}
        canManage={admin}
        client={client}
        error={accountsQuery.error ?? catalogQuery.error}
        invalidate={invalidate}
        loading={accountsQuery.isPending || catalogQuery.isPending}
        presets={presets}
      />
      <PlaygroundCard accounts={accounts} canRun={canRun} client={client} presets={presets} />
    </div>
  );
}
