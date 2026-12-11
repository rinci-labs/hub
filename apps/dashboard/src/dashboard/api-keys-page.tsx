import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, Trash2Icon } from "lucide-react";

import { defaultApiBase, type ApiClient, type AuthSession } from "../api";
import {
  canSeeAllKeys,
  createApiKey,
  grantableScopes,
  listApiKeys,
  renewApiKey,
  revokeApiKey,
  scopeLabel,
  SCOPE_INFO,
  updateApiKey,
  type ApiKeyScope,
  type ApiKeyStatus,
  type ApiKeySummary,
  type UpdateApiKeyInput,
} from "../keys-api";
import { FormField, FormModal, ResourceTable, SectionCard, useConfirm, type RowAction } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

// ----------------------------------------------------------------- helpers

const DAY_MS = 24 * 60 * 60 * 1000;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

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

/** "3 hours ago", "yesterday", "in 2 weeks". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 365 * DAY_MS],
    ["month", 30 * DAY_MS],
    ["week", 7 * DAY_MS],
    ["day", DAY_MS],
    ["hour", 60 * 60 * 1000],
    ["minute", 60 * 1000],
  ];
  for (const [unit, size] of units) {
    if (abs >= size) return relativeFormat.format(Math.round(diff / size), unit);
  }
  return "just now";
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={label}
      onPress={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        });
      }}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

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

/** A curl call that works with the key's scopes. */
export function curlExample(scopes: string[]): string {
  const base = `${defaultApiBase.replace(/\/$/, "")}/api`;
  const auth = `  -H "Authorization: Bearer $HUB_API_KEY"`;
  const has = (scope: string) => scopes.includes("*") || scopes.includes(scope);
  if (has("emails:send") && !has("user")) {
    return [
      `curl -X POST "${base}/emails" \\`,
      `${auth} \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -d '{"from": "you@example.com", "to": "someone@example.com", "subject": "Hello", "text": "Hi"}'`,
    ].join("\n");
  }
  if (has("user")) return [`curl "${base}/auth/me" \\`, auth].join("\n");
  return [`curl -X POST "${base}/..." \\`, auth].join("\n");
}

// ------------------------------------------------------------------ expiry

type ExpiryChoice = "keep" | "never" | "30" | "90" | "365" | "custom";

const EXPIRY_OPTIONS: Array<{ value: ExpiryChoice; label: string }> = [
  { value: "never", label: "Never" },
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "365", label: "In 365 days" },
  { value: "custom", label: "On a date" },
];

/** The ISO expiry for a choice; undefined for "keep"; a string error when invalid. */
export function resolveExpiry(
  choice: ExpiryChoice,
  customDate: string,
  now: number = Date.now(),
): { value: string | null | undefined } | { error: string } {
  if (choice === "keep") return { value: undefined };
  if (choice === "never") return { value: null };
  if (choice === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customDate)) return { error: "Pick a date." };
    // The key works until the end of the chosen day, local time.
    const end = new Date(`${customDate}T23:59:59`);
    if (Number.isNaN(end.getTime())) return { error: "Pick a valid date." };
    if (end.getTime() <= now) return { error: "Pick a date in the future." };
    return { value: end.toISOString() };
  }
  return { value: new Date(now + Number(choice) * DAY_MS).toISOString() };
}

function ExpiryFields({
  choice,
  customDate,
  error,
  current,
  onChoice,
  onDate,
}: {
  choice: ExpiryChoice;
  customDate: string;
  error?: string | undefined;
  /** Set when editing: adds a "keep" option describing the current expiry. */
  current?: string | null;
  onChoice: (choice: ExpiryChoice) => void;
  onDate: (date: string) => void;
}) {
  const options =
    current === undefined
      ? EXPIRY_OPTIONS
      : [
          {
            value: "keep" as const,
            label: current ? `Keep (${dateFormat.format(new Date(current))})` : "Keep (never expires)",
          },
          ...EXPIRY_OPTIONS,
        ];
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      <FormField hint="Apps using the key stop working when it expires." label="Expires">
        <Select
          aria-label="Expiry"
          onValueChange={(value) => onChoice(value as ExpiryChoice)}
          options={options}
          value={choice}
        />
      </FormField>
      {choice === "custom" ? (
        <FormField error={error} htmlFor="api-key-expiry-date" label="Expiry date" required>
          <Input
            aria-invalid={Boolean(error)}
            id="api-key-expiry-date"
            onChange={(event) => onDate(event.target.value)}
            type="date"
            value={customDate}
          />
        </FormField>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------- permissions

function ScopeChecklist({
  selected,
  grantable,
  onChange,
  error,
}: {
  selected: string[];
  grantable: ApiKeyScope[];
  onChange: (scopes: string[]) => void;
  error?: string | undefined;
}) {
  // Scopes already on the key stay listed (they can be removed) even when
  // this session could not grant them again.
  const listed = [
    ...grantable,
    ...selected.filter((scope) => !grantable.includes(scope as ApiKeyScope)),
  ];
  const toggle = (scope: string, on: boolean) =>
    onChange(on ? [...selected, scope] : selected.filter((item) => item !== scope));

  return (
    <FormField error={error} label="Permissions" required>
      <ul className="grid gap-1 rounded-lg border p-1">
        {listed.map((scope) => {
          const info = (SCOPE_INFO as Record<string, (typeof SCOPE_INFO)[ApiKeyScope] | undefined>)[scope];
          const checked = selected.includes(scope);
          const canGrant = grantable.includes(scope as ApiKeyScope);
          const id = `api-key-scope-${scope.replace(/[^a-z0-9]/gi, "-")}`;
          return (
            <li className="flex min-w-0 items-start gap-2.5 rounded-md p-2 hover:bg-muted/30" key={scope}>
              <div className="pt-0.5">
                <Checkbox
                  aria-labelledby={`${id}-label`}
                  checked={checked}
                  disabled={!checked && !canGrant}
                  onCheckedChange={(value) => toggle(scope, value)}
                />
              </div>
              <div className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium" id={`${id}-label`}>
                  {info?.label ?? scope} <code className="text-xs font-normal text-dim">({scope})</code>
                </span>
                <span className="text-xs break-words text-dim">
                  {info?.description ?? "Unknown permission."}
                  {!canGrant ? " You cannot grant this again once removed." : ""}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {selected.includes("*") ? (
        <Alert variant="warning">
          <AlertDescription>
            Full access lets this key do anything its owner can, including admin actions. Prefer the narrow permissions
            an app needs.
          </AlertDescription>
        </Alert>
      ) : null}
    </FormField>
  );
}

function ScopeBadges({ scopes }: { scopes: string[] }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {scopes.map((scope) => (
        <Badge className="normal-case" key={scope} title={scope} variant={scope === "*" ? "warning" : "secondary"}>
          {scopeLabel(scope)}
        </Badge>
      ))}
    </span>
  );
}

// ------------------------------------------------------------ token reveal

export type RevealedToken = { token: string; name: string; scopes: string[]; renewed: boolean };

/** Shows a new token once. Closing needs the "I copied it" box ticked. */
function TokenModal({ reveal, onClose }: { reveal: RevealedToken; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <FormModal
      canSubmit={acknowledged}
      description={
        reveal.renewed
          ? `The old key for ${reveal.name} no longer works. Copy the new one now: it is shown only once.`
          : `Copy the key for ${reveal.name} now: it is shown only once and cannot be recovered.`
      }
      onOpenChange={(open) => {
        if (!open && acknowledged) onClose();
      }}
      onSubmit={onClose}
      open
      submitLabel="Done"
      title={reveal.renewed ? "Your renewed API key" : "Your new API key"}
    >
      <FormField label="API key">
        <CodeBlock label="Copy API key" value={reveal.token} />
      </FormField>
      <FormField hint="Set HUB_API_KEY to the key in your app or shell." label="Try it">
        <CodeBlock label="Copy curl example" value={curlExample(reveal.scopes)} />
      </FormField>
      <label className="flex items-center gap-2 border-t pt-4 text-sm">
        <Checkbox aria-label="I copied it" checked={acknowledged} onCheckedChange={setAcknowledged} />
        I copied it and stored it somewhere safe
      </label>
    </FormModal>
  );
}

// ------------------------------------------------------------- create form

function CreateKeyModal({
  session,
  client,
  onCreated,
  onOpenChange,
}: {
  session: AuthSession;
  client: ApiClient;
  onCreated: (reveal: RevealedToken) => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
}) {
  const grantable = grantableScopes(session);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(() =>
    grantable.includes("emails:send") ? ["emails:send"] : [],
  );
  const [expiry, setExpiry] = useState<ExpiryChoice>("90");
  const [customDate, setCustomDate] = useState("");
  const [touched, setTouched] = useState(false);

  const expiryResult = resolveExpiry(expiry, customDate);
  const errors: Record<string, string> = {};
  if (!name.trim()) errors.name = "Enter a name.";
  else if (name.trim().length > 120) errors.name = "Use at most 120 characters.";
  if (scopes.length === 0) errors.scopes = "Pick at least one permission.";
  if ("error" in expiryResult) errors.expiry = expiryResult.error;
  const shown = touched ? errors : {};

  const create = useMutation({
    mutationFn: () =>
      createApiKey(client, {
        name: name.trim(),
        scopes,
        expiresAt: "value" in expiryResult ? (expiryResult.value ?? null) : null,
      }),
    onSuccess: async (key) => {
      await onCreated({ token: key.token, name: key.name, scopes: key.scopes, renewed: false });
    },
  });

  return (
    <FormModal
      description="Give the key only the permissions the app needs. You see the key once, right after creating it."
      error={errorText(create.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(errors).length === 0) create.mutate();
      }}
      open
      pending={create.isPending}
      pendingLabel="Creating..."
      submitLabel="Create key"
      title="Create API key"
    >
      <FormField error={shown.name} hint="Where the key is used, e.g. the app or server." htmlFor="api-key-name" label="Name" required>
        <Input
          aria-invalid={Boolean(shown.name)}
          autoComplete="off"
          id="api-key-name"
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          placeholder="billing-service"
          value={name}
        />
      </FormField>
      <ScopeChecklist error={shown.scopes} grantable={grantable} onChange={setScopes} selected={scopes} />
      <ExpiryFields
        choice={expiry}
        customDate={customDate}
        error={shown.expiry}
        onChoice={setExpiry}
        onDate={setCustomDate}
      />
    </FormModal>
  );
}

// --------------------------------------------------------------- edit form

function EditKeyModal({
  apiKey,
  session,
  client,
  onSaved,
  onOpenChange,
}: {
  apiKey: ApiKeySummary;
  session: AuthSession;
  client: ApiClient;
  onSaved: () => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
}) {
  const grantable = grantableScopes(session);
  const [name, setName] = useState(apiKey.name);
  const [scopes, setScopes] = useState<string[]>(apiKey.scopes);
  const [expiry, setExpiry] = useState<ExpiryChoice>("keep");
  const [customDate, setCustomDate] = useState("");
  const [touched, setTouched] = useState(false);

  const expiryResult = resolveExpiry(expiry, customDate);
  const errors: Record<string, string> = {};
  if (!name.trim()) errors.name = "Enter a name.";
  else if (name.trim().length > 120) errors.name = "Use at most 120 characters.";
  if (scopes.length === 0) errors.scopes = "Pick at least one permission.";
  if ("error" in expiryResult) errors.expiry = expiryResult.error;
  const shown = touched ? errors : {};

  const changes: UpdateApiKeyInput = {};
  if (name.trim() !== apiKey.name) changes.name = name.trim();
  const sameScopes = scopes.length === apiKey.scopes.length && scopes.every((scope) => apiKey.scopes.includes(scope));
  if (!sameScopes) changes.scopes = scopes;
  if ("value" in expiryResult && expiryResult.value !== undefined) changes.expiresAt = expiryResult.value;
  const changed = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () => updateApiKey(client, apiKey.id, changes),
    onSuccess: async () => {
      await onSaved();
      onOpenChange(false);
    },
  });

  return (
    <FormModal
      canSubmit={changed}
      description="Changes apply right away to every app using this key. The key itself stays the same."
      error={errorText(save.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(errors).length === 0 && changed) save.mutate();
      }}
      open
      pending={save.isPending}
      submitLabel="Save changes"
      title={`Edit ${apiKey.name}`}
    >
      <FormField error={shown.name} htmlFor="api-key-edit-name" label="Name" required>
        <Input
          aria-invalid={Boolean(shown.name)}
          autoComplete="off"
          id="api-key-edit-name"
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
      </FormField>
      <ScopeChecklist error={shown.scopes} grantable={grantable} onChange={setScopes} selected={scopes} />
      <ExpiryFields
        choice={expiry}
        current={apiKey.expiresAt}
        customDate={customDate}
        error={shown.expiry}
        onChoice={setExpiry}
        onDate={setCustomDate}
      />
    </FormModal>
  );
}

// -------------------------------------------------------------------- list

type StatusFilter = "all" | ApiKeyStatus;
type View = "mine" | "everyone";

const STATUS_BADGE: Record<ApiKeyStatus, { label: string; variant: "success" | "warning" | "outline" }> = {
  active: { label: "Active", variant: "success" },
  expired: { label: "Expired", variant: "warning" },
  revoked: { label: "Revoked", variant: "outline" },
};

export function filterKeys(keys: ApiKeySummary[], status: StatusFilter, search: string): ApiKeySummary[] {
  const needle = search.trim().toLowerCase();
  return keys.filter((key) => {
    if (status !== "all" && key.status !== status) return false;
    if (!needle) return true;
    return [key.name, key.keyPrefix, key.owner.email, key.owner.name ?? "", ...key.scopes].some((value) =>
      value.toLowerCase().includes(needle),
    );
  });
}

// -------------------------------------------------------------------- page

export function ApiKeysPage({
  cacheKey,
  client,
  session,
}: {
  cacheKey: string;
  client: ApiClient;
  session: AuthSession;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const admin = canSeeAllKeys(session);
  const readOnly = session.method === "api_key";
  const [view, setView] = useState<View>("mine");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiKeySummary | null>(null);
  const [reveal, setReveal] = useState<RevealedToken | null>(null);

  const everyone = admin && view === "everyone";
  const keysQuery = useQuery({
    queryKey: ["api-keys", cacheKey, everyone ? "all" : "mine"],
    queryFn: () => listApiKeys(client, { all: everyone }),
    enabled: Boolean(session.tenant),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["api-keys", cacheKey] });

  const renew = useMutation({
    mutationFn: (key: ApiKeySummary) => renewApiKey(client, key.id),
    onSuccess: async (result) => {
      setReveal({ token: result.token, name: result.name, scopes: result.scopes, renewed: true });
      await invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: (key: ApiKeySummary) => revokeApiKey(client, key.id),
    onSuccess: invalidate,
  });

  const keys = useMemo(() => keysQuery.data?.apiKeys ?? [], [keysQuery.data]);
  const rows = useMemo(() => filterKeys(keys, status, search), [keys, status, search]);

  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>Select or create a tenant first.</AlertDescription>
      </Alert>
    );
  }

  const createButton = readOnly ? null : (
    <Button onPress={() => setCreating(true)} size="sm">
      <PlusIcon /> Create key
    </Button>
  );

  const actions = (key: ApiKeySummary): RowAction[] => {
    if (readOnly || key.status === "revoked") return [];
    return [
      { label: "Edit", icon: <PencilIcon />, onSelect: () => setEditing(key) },
      {
        label: "Renew",
        icon: <RefreshCwIcon />,
        onSelect: () => {
          void confirm({
            title: `Renew ${key.name}?`,
            description:
              "You get a new key with the same name, permissions and expiry. The current key stops working now, so update the apps that use it.",
            confirmLabel: "Renew key",
            destructive: false,
          }).then((ok) => {
            if (ok) renew.mutate(key);
          });
        },
      },
      {
        label: "Revoke",
        icon: <Trash2Icon />,
        destructive: true,
        onSelect: () => {
          void confirm({
            title: `Revoke ${key.name}?`,
            description:
              "Apps using this key stop working right away. A revoked key cannot be turned back on; create a new one instead.",
            confirmLabel: "Revoke key",
          }).then((ok) => {
            if (ok) revoke.mutate(key);
          });
        },
      },
    ];
  };

  const filtered = status !== "all" || search.trim() !== "";
  const empty = filtered
    ? { title: "No keys match", description: "Try another filter or search." }
    : {
        title: everyone ? "No API keys in this tenant yet" : "You have no API keys yet",
        description: "Apps and scripts use an API key to call the hub. Create one per app so you can revoke it alone.",
        ...(createButton ? { action: createButton } : {}),
      };

  return (
    <div className="grid min-w-0 gap-4">
      <SectionCard
        action={createButton}
        description="API keys let your apps and scripts call the hub with only the permissions you give them."
        title="API keys"
      >
        {readOnly ? (
          <Alert>
            <AlertDescription>
              You are signed in with an API key, so this page is read-only. Sign in with your account to create or
              change keys.
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="@container/filters min-w-0">
          <div className="flex flex-col gap-2 @xl/filters:flex-row @xl/filters:flex-wrap @xl/filters:items-center">
            {admin ? (
              <ToggleGroup
                aria-label="Whose keys"
                onValueChange={(value) => {
                  if (value === "mine" || value === "everyone") setView(value);
                }}
                value={view}
              >
                <ToggleGroupItem value="mine">Mine</ToggleGroupItem>
                <ToggleGroupItem value="everyone">Everyone</ToggleGroupItem>
              </ToggleGroup>
            ) : null}
            <ToggleGroup
              aria-label="Key status"
              onValueChange={(value) => setStatus(value as StatusFilter)}
              value={status}
            >
              <ToggleGroupItem value="all">All</ToggleGroupItem>
              <ToggleGroupItem value="active">Active</ToggleGroupItem>
              <ToggleGroupItem value="revoked">Revoked</ToggleGroupItem>
              <ToggleGroupItem value="expired">Expired</ToggleGroupItem>
            </ToggleGroup>
            <div className="min-w-0 @xl/filters:ml-auto @xl/filters:w-64">
              <Input
                aria-label="Search keys"
                leftElement={<SearchIcon className="size-4" />}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name, prefix or owner"
                type="search"
                value={search}
              />
            </div>
          </div>
        </div>
        <ErrorLine error={keysQuery.error ?? renew.error ?? revoke.error} />
        <ResourceTable
          actions={readOnly ? undefined : actions}
          aria-label="API keys"
          columns={[
            {
              id: "permissions",
              header: "Permissions",
              className: everyone ? "w-[22%]" : "w-[26%]",
              cell: (key) => <ScopeBadges scopes={key.scopes} />,
            },
            ...(everyone
              ? [
                  {
                    id: "owner",
                    header: "Owner",
                    className: "w-[16%]",
                    cell: (key: ApiKeySummary) => (
                      <span className="truncate text-dim" title={key.owner.email}>
                        {key.owner.email}
                      </span>
                    ),
                  },
                ]
              : []),
            {
              id: "created",
              header: "Created",
              className: "w-[12%]",
              hideOnCard: true,
              cell: (key) => <span className="text-dim">{dateFormat.format(new Date(key.createdAt))}</span>,
            },
            {
              id: "lastUsed",
              header: "Last used",
              className: "w-[12%]",
              cell: (key) =>
                key.lastUsedAt ? (
                  <span className="text-dim" title={new Date(key.lastUsedAt).toLocaleString()}>
                    {relativeTime(key.lastUsedAt)}
                  </span>
                ) : (
                  <span className="text-faint">Never</span>
                ),
            },
            {
              id: "expires",
              header: "Expires",
              className: "w-[14%]",
              cell: (key) =>
                key.expiresAt ? (
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-dim">
                    {dateFormat.format(new Date(key.expiresAt))}
                    {key.status === "expired" ? <Badge variant="warning">Expired</Badge> : null}
                  </span>
                ) : (
                  <span className="text-faint">Never</span>
                ),
            },
            {
              id: "status",
              header: "Status",
              className: "w-[10%]",
              cell: (key) => (
                <Badge variant={STATUS_BADGE[key.status].variant}>{STATUS_BADGE[key.status].label}</Badge>
              ),
            },
          ]}
          empty={empty}
          loading={keysQuery.isPending}
          primary={{
            id: "name",
            header: "Name",
            cell: (key) => (
              <span className="grid min-w-0">
                <span className="truncate">{key.name}</span>
                <code className="truncate text-xs font-normal text-dim">{key.keyPrefix}...</code>
              </span>
            ),
          }}
          rowKey={(key) => key.id}
          rows={rows}
          rowLabel={(key) => key.name}
        />
      </SectionCard>

      {creating ? (
        <CreateKeyModal
          client={client}
          onCreated={async (next) => {
            setCreating(false);
            setReveal(next);
            await invalidate();
          }}
          onOpenChange={setCreating}
          session={session}
        />
      ) : null}
      {editing ? (
        <EditKeyModal
          apiKey={editing}
          client={client}
          key={editing.id}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          onSaved={invalidate}
          session={session}
        />
      ) : null}
      {reveal ? <TokenModal onClose={() => setReveal(null)} reveal={reveal} /> : null}
    </div>
  );
}
