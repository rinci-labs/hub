import { useId, useState, type MouseEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  SendIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserCogIcon,
  XIcon,
} from "lucide-react";
import { sessionCacheId } from "../api";
import { dashboardPagePath } from "../paths";
import type {
  ApiClient,
  AuthSession,
  CreateTenantProviderInput,
  TenantDomain,
  TenantInvitation,
  TenantMember,
  TenantProvider,
  TenantRole,
} from "../api";
import { FormField, FormModal, FormRow, FormSection, ResourceTable, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  DEFAULT_PRESET_ID,
  EMAIL_PRESETS,
  matchPreset,
  presetById,
  providerTypeLabel,
  regionForHost,
  type EmailPreset,
  type ProviderType,
  type TlsMode,
} from "@/lib/email-presets";
import { ProviderTestModal } from "./provider-test";

const NEW_TENANT = "__new__";
/** Anchor of the members list, for the "Invite your team" step. */
const membersSectionId = "tenant-members";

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

/**
 * Open / close state for one modal. Each `show` bumps `key`, so the modal is
 * remounted with a fresh form (and a fresh mutation, so no stale error).
 */
function useModal<T>() {
  const [state, setState] = useState<{ open: boolean; target: T | null; key: number }>({
    open: false,
    target: null,
    key: 0,
  });
  return {
    ...state,
    show: (target: T | null = null) => setState((current) => ({ open: true, target, key: current.key + 1 })),
    onOpenChange: (open: boolean) => setState((current) => ({ ...current, open })),
  };
}

function rolesFor(session: AuthSession): TenantRole[] {
  const canGrantOwner = session.platformAdmin || session.tenant?.role === "owner";
  return canGrantOwner ? ["member", "admin", "owner"] : ["member", "admin"];
}

const roleLabel: Record<TenantRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

function roleOptions(roles: TenantRole[]) {
  return roles.map((value) => ({ value, label: roleLabel[value] }));
}

function formatDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleDateString() : "";
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(event: MouseEvent) {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard blocked: the value stays selectable on screen.
    }
  }

  return (
    <Button aria-label={copied ? "Copied" : label} onClick={copy} size="icon-sm" type="button" variant="ghost">
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

// ---------------------------------------------------------------- domains

function DnsField({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-1.5">
      <span className="text-xs text-dim">{label}</span>
      <div className="flex items-start gap-2 rounded-lg border bg-muted/30 py-1.5 pr-1.5 pl-3">
        <code className="min-w-0 flex-1 self-center font-mono text-xs break-all select-all">{value}</code>
        <CopyButton label={`Copy ${label.toLowerCase()}`} value={value} />
      </div>
    </div>
  );
}

function AddDomainModal({
  client,
  cacheKey,
  open,
  onOpenChange,
  onAdded,
}: {
  client: ApiClient;
  cacheKey: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (domain: TenantDomain) => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [domain, setDomain] = useState("");
  const add = useMutation({
    mutationFn: (value: string) => client.addTenantDomain(value),
    onSuccess: async (created) => {
      setDomain("");
      onOpenChange(false);
      onAdded(created);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "domains"] });
    },
  });

  return (
    <FormModal
      canSubmit={domain.trim().length > 0}
      description="You will get a TXT record to publish at your DNS host."
      error={errorText(add.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => add.mutate(domain.trim())}
      open={open}
      pending={add.isPending}
      pendingLabel="Adding..."
      size="sm"
      submitLabel="Add domain"
      title="Add sender domain"
    >
      <FormField htmlFor={id} hint="The part after the @ in your sender address." label="Domain" required>
        <Input
          autoComplete="off"
          autoFocus
          id={id}
          onChange={(event) => setDomain(event.target.value)}
          placeholder="example.com"
          value={domain}
        />
      </FormField>
    </FormModal>
  );
}

function DnsRecordModal({
  client,
  cacheKey,
  domain,
  open,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  domain: TenantDomain;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const verify = useMutation({
    mutationFn: () => client.verifyTenantDomain(domain.id),
    onSuccess: async () => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "domains"] });
    },
  });

  return (
    <FormModal
      description={`Add this TXT record at the DNS host for ${domain.domain}, then verify. DNS changes can take a few minutes.`}
      error={errorText(verify.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => verify.mutate()}
      open={open}
      pending={verify.isPending}
      pendingLabel="Checking..."
      submitLabel="Verify now"
      title="DNS record"
    >
      <div className="grid gap-3">
        <DnsField label="Type" value={domain.verification.type} />
        <DnsField label="Name" value={domain.verification.name} />
        <DnsField label="Value" value={domain.verification.value} />
      </div>
    </FormModal>
  );
}

/** Sender domains of the current tenant. Shown on the Email page. */
export function DomainsCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const key = ["tenant", cacheKey, "domains"];
  const domainsQuery = useQuery({ queryKey: key, queryFn: () => client.tenantDomains() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const addModal = useModal<never>();
  const dnsModal = useModal<TenantDomain>();

  const verify = useMutation({
    mutationFn: (item: TenantDomain) => client.verifyTenantDomain(item.id),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (item: TenantDomain) => client.removeTenantDomain(item.id),
    onSuccess: invalidate,
  });

  const domains = domainsQuery.data?.domains ?? [];
  const addButton = (
    <Button onClick={() => addModal.show()}>
      <PlusIcon data-icon="inline-start" />
      Add domain
    </Button>
  );

  return (
    <SectionCard
      action={addButton}
      description="Emails may only be sent from verified domains. Publish the TXT record, then verify."
      title="Sender domains"
    >
      <ErrorLine error={verify.error ?? remove.error ?? domainsQuery.error} />
      <ResourceTable
        actions={(item) => [
          ...(item.status === "pending"
            ? [
                {
                  label: "Show DNS record",
                  icon: <FileTextIcon />,
                  onSelect: () => dnsModal.show(item),
                },
                {
                  label: "Verify",
                  icon: <ShieldCheckIcon />,
                  disabled: verify.isPending,
                  onSelect: () => verify.mutate(item),
                },
              ]
            : []),
          {
            label: "Remove",
            icon: <Trash2Icon />,
            destructive: true,
            disabled: remove.isPending,
            onSelect: async () => {
              const ok = await confirm({
                title: `Remove ${item.domain}?`,
                description: "Emails sent from this domain will be rejected until you add and verify it again.",
                confirmLabel: "Remove domain",
              });
              if (ok) remove.mutate(item);
            },
          },
        ]}
        aria-label="Sender domains"
        columns={[
          {
            id: "status",
            header: "Status",
            className: "w-[120px]",
            cell: (item) =>
              item.status === "verified" ? (
                <Badge variant="success">Verified</Badge>
              ) : (
                <Badge variant="warning">Pending</Badge>
              ),
          },
          {
            id: "record",
            header: "DNS record",
            className: "w-[150px]",
            cell: (item) =>
              item.status === "verified" ? (
                <span className="text-dim">Verified {formatDate(item.verifiedAt)}</span>
              ) : (
                <Button onClick={() => dnsModal.show(item)} size="sm" variant="outline">
                  <FileTextIcon data-icon="inline-start" />
                  Show record
                </Button>
              ),
          },
        ]}
        empty={{
          title: "No domains yet",
          description: "Add the domain you send from, then publish its TXT record.",
          action: addButton,
        }}
        loading={domainsQuery.isLoading}
        rows={domains}
        primary={{ id: "domain", header: "Domain", cell: (item) => item.domain }}
        rowKey={(item) => item.id}
        rowLabel={(item) => item.domain}
      />
      {addModal.key > 0 ? (
        <AddDomainModal
          cacheKey={cacheKey}
          client={client}
          key={addModal.key}
          onAdded={(created) => {
            if (created.status === "pending") dnsModal.show(created);
          }}
          onOpenChange={addModal.onOpenChange}
          open={addModal.open}
        />
      ) : null}
      {dnsModal.target ? (
        <DnsRecordModal
          cacheKey={cacheKey}
          client={client}
          domain={dnsModal.target}
          key={dnsModal.key}
          onOpenChange={dnsModal.onOpenChange}
          open={dnsModal.open}
        />
      ) : null}
    </SectionCard>
  );
}

// ---------------------------------------------------------------- providers

const secretLabels: Record<ProviderType, string> = {
  smtp: "SMTP password",
  zoho: "SMTP password",
  resend: "Resend API key",
  ses: "Secret access key",
  acs: "Access key",
};

const tlsOptions: { value: TlsMode; label: string }[] = [
  { value: "auto", label: "Auto (by port)" },
  { value: "starttls", label: "STARTTLS required" },
  { value: "implicit", label: "Implicit TLS" },
];

const tlsLabel: Record<TlsMode, string> = { auto: "TLS by port", starttls: "STARTTLS", implicit: "implicit TLS" };

type ProviderDraft = {
  /** The Service chosen in Add; it only prefills the fields below. */
  presetId: string;
  /** Region of a preset with several SMTP hosts (SES SMTP, Mailgun, Zoho). */
  presetRegion: string;
  name: string;
  type: ProviderType;
  priority: string;
  enabled: boolean;
  host: string;
  port: string;
  user: string;
  tls: TlsMode;
  region: string;
  accessKeyId: string;
  configurationSet: string;
  endpoint: string;
  /** ACS connection string; split into endpoint and access key, never sent as is. */
  connectionString: string;
  defaultFrom: string;
  secret: string;
};

/** The draft fields a preset fills in. Name only when the user has not typed one. */
export function presetFields(
  preset: EmailPreset,
  current: Pick<ProviderDraft, "name" | "presetId">,
  regionValue?: string,
): Partial<ProviderDraft> {
  const region = preset.regions?.find((entry) => entry.value === regionValue) ?? preset.regions?.[0];
  const previous = presetById(current.presetId);
  const keepName = current.name.trim() !== "" && current.name !== previous.name;
  return {
    presetId: preset.id,
    presetRegion: region?.value ?? "",
    type: preset.type,
    name: keepName ? current.name : preset.name,
    host: region?.host ?? preset.host ?? "",
    port: preset.port !== undefined ? String(preset.port) : "",
    tls: preset.tls ?? "auto",
    user: preset.user ?? "",
  };
}

function draftFrom(provider: TenantProvider | null): ProviderDraft {
  const base: ProviderDraft = {
    presetId: DEFAULT_PRESET_ID,
    presetRegion: "",
    name: provider?.name ?? "",
    type: provider?.type ?? "smtp",
    priority: String(provider?.priority ?? 0),
    enabled: provider?.enabled ?? true,
    host: provider?.config.host ?? "",
    port: provider?.config.port !== undefined ? String(provider.config.port) : "",
    user: provider?.config.user ?? "",
    tls: provider?.config.tls ?? "auto",
    region: provider?.config.region ?? "",
    accessKeyId: provider?.config.accessKeyId ?? "",
    configurationSet: provider?.config.configurationSet ?? "",
    endpoint: provider?.type === "acs" ? (provider.config.endpoint ?? "") : "",
    connectionString: "",
    defaultFrom: provider?.config.defaultFrom ?? "",
    // Secrets are never sent back by the API, so never prefilled.
    secret: "",
  };
  if (provider) {
    const preset = matchPreset(provider);
    return {
      ...base,
      presetId: preset?.id ?? DEFAULT_PRESET_ID,
      presetRegion: preset ? (regionForHost(preset, provider.config.host)?.value ?? "") : "",
    };
  }
  return { ...base, ...presetFields(presetById(DEFAULT_PRESET_ID), base) };
}

/**
 * Splits an ACS connection string ("endpoint=https://...;accesskey=...")
 * into its endpoint and access key. Returns null when either part is missing.
 */
export function parseAcsConnectionString(value: string): { endpoint: string; accessKey: string } | null {
  const parts = new Map<string, string>();
  for (const part of value.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    parts.set(part.slice(0, index).trim().toLowerCase(), part.slice(index + 1).trim());
  }
  const endpoint = parts.get("endpoint")?.replace(/\/+$/, "");
  const accessKey = parts.get("accesskey");
  return endpoint && accessKey ? { endpoint, accessKey } : null;
}

const ACS_ENDPOINT_PATTERN = /^https:\/\/([a-z0-9-]+\.)+communication\.azure\.com\/?$/i;
const AWS_REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;

/**
 * Only the config fields that have a value; empty ones keep what is stored.
 * `storedTls` is the saved TLS mode, so switching back to "auto" is sent.
 */
function configFrom(draft: ProviderDraft, storedTls?: TlsMode): CreateTenantProviderInput["config"] {
  const config: CreateTenantProviderInput["config"] = {};
  if (draft.defaultFrom.trim()) config.defaultFrom = draft.defaultFrom.trim();
  if (draft.type === "smtp" || draft.type === "zoho") {
    if (draft.host.trim()) config.host = draft.host.trim();
    if (draft.port.trim()) config.port = Number(draft.port);
    if (draft.user.trim()) config.user = draft.user.trim();
    if (draft.tls !== "auto" || storedTls) config.tls = draft.tls;
  }
  if (draft.type === "ses") {
    if (draft.region.trim()) config.region = draft.region.trim();
    if (draft.accessKeyId.trim()) config.accessKeyId = draft.accessKeyId.trim();
    if (draft.configurationSet.trim()) config.configurationSet = draft.configurationSet.trim();
  }
  if (draft.type === "acs" && draft.endpoint.trim()) {
    config.endpoint = draft.endpoint.trim().replace(/\/+$/, "");
  }
  return config;
}

const EMAIL_ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function isEmailAddress(value: string): boolean {
  const address = /<([^<>]+)>\s*$/.exec(value)?.[1] ?? value;
  return EMAIL_ADDRESS.test(address.trim());
}

/**
 * A default sender is required when the provider has no address to fall
 * back on: SES, ACS and Resend, and SMTP logins that are not an address
 * (SendGrid's "apikey", a Postmark token, an SES SMTP key). The API checks
 * the same rule.
 */
export function needsDefaultSender(draft: Pick<ProviderDraft, "type" | "user">): boolean {
  if (draft.type === "smtp" || draft.type === "zoho") return !isEmailAddress(draft.user);
  return true;
}

function senderReady(draft: ProviderDraft): boolean {
  const from = draft.defaultFrom.trim();
  if (from) return isEmailAddress(from);
  return !needsDefaultSender(draft);
}

function providerReady(draft: ProviderDraft): boolean {
  if (!senderReady(draft)) return false;
  if (draft.type === "resend") return true;
  if (draft.type === "ses") {
    return AWS_REGION_PATTERN.test(draft.region.trim()) && Boolean(draft.accessKeyId.trim());
  }
  if (draft.type === "acs") return ACS_ENDPOINT_PATTERN.test(draft.endpoint.trim());
  return Boolean(draft.host.trim() && draft.port.trim() && draft.user.trim());
}

function ProviderModal({
  client,
  cacheKey,
  provider,
  open,
  onOpenChange,
  onCreated,
}: {
  client: ApiClient;
  cacheKey: string;
  /** The provider to edit, or null to add one. */
  provider: TenantProvider | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new provider after an add. */
  onCreated?: (provider: TenantProvider) => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [draft, setDraft] = useState<ProviderDraft>(() => draftFrom(provider));
  const editing = provider !== null;
  const preset = presetById(draft.presetId);
  // A preset with a known server hides host, port and TLS behind "Change".
  const [showServer, setShowServer] = useState(() => editing || !(preset.host || preset.regions));
  const isSmtp = draft.type === "smtp" || draft.type === "zoho";
  const set = <K extends keyof ProviderDraft>(field: K, value: ProviderDraft[K]) =>
    setDraft((current) => ({ ...current, [field]: value }));

  const save = useMutation({
    mutationFn: (value: ProviderDraft) => {
      const common = {
        name: value.name.trim(),
        priority: Number(value.priority) || 0,
        enabled: value.enabled,
        config: configFrom(value, provider?.config.tls),
      };
      if (provider) {
        return client.updateTenantProvider(provider.id, {
          ...common,
          ...(value.secret ? { secret: value.secret } : {}),
        });
      }
      return client.createTenantProvider({ ...common, type: value.type, secret: value.secret });
    },
    onSuccess: async (saved) => {
      onOpenChange(false);
      if (!provider) onCreated?.(saved);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "providers"] });
    },
  });

  const choosePreset = (presetId: string) => {
    const next = presetById(presetId);
    setDraft((current) => ({ ...current, ...presetFields(next, current) }));
    setShowServer(!(next.host || next.regions));
  };
  const chooseRegion = (value: string) =>
    setDraft((current) => {
      const region = preset.regions?.find((entry) => entry.value === value);
      return { ...current, presetRegion: value, ...(region ? { host: region.host } : {}) };
    });

  const canSubmit = Boolean(draft.name.trim() && providerReady(draft) && (editing || draft.secret));
  // In Edit, only a preset that matches the stored host renames the fields.
  const labelPreset = editing && !matchPreset(provider) ? null : preset;
  const secretLabel = labelPreset?.secretLabel ?? secretLabels[draft.type];
  const userLabel = labelPreset?.userLabel ?? "SMTP username";
  const connectionParsed = draft.connectionString ? parseAcsConnectionString(draft.connectionString) : null;

  /** Fills the endpoint and access key from a pasted ACS connection string. */
  const setConnectionString = (value: string) => {
    const parsed = parseAcsConnectionString(value);
    setDraft((current) => ({
      ...current,
      connectionString: value,
      ...(parsed ? { endpoint: parsed.endpoint, secret: parsed.accessKey } : {}),
    }));
  };

  const serverSummary = `${draft.host || "no host"}, port ${draft.port || "?"}, ${tlsLabel[draft.tls]}`;
  const matched = editing ? matchPreset(provider) : null;

  return (
    <FormModal
      canSubmit={canSubmit}
      description={
        editing
          ? `Changes apply to the next email sent.${matched ? ` Service: ${matched.label}.` : ""}`
          : "Pick your email service. We fill in the server details; you add the login. Secrets are encrypted and never shown again."
      }
      error={errorText(save.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => save.mutate(draft)}
      open={open}
      pending={save.isPending}
      pendingLabel={editing ? "Saving..." : "Adding..."}
      size="lg"
      submitLabel={editing ? "Save changes" : "Add provider"}
      title={editing ? `Edit ${provider.name}` : "Add email provider"}
    >
      <FormSection title="Service">
        <FormRow>
          {editing ? (
            <FormField hint="The type cannot be changed." label="Type">
              <Select
                aria-label="Provider type"
                disabled
                onValueChange={() => {}}
                options={(Object.keys(providerTypeLabel) as ProviderType[]).map((value) => ({
                  value,
                  label: providerTypeLabel[value],
                }))}
                value={draft.type}
              />
            </FormField>
          ) : (
            <FormField hint={preset.hint} label="Service">
              <Select
                aria-label="Service"
                onValueChange={choosePreset}
                options={EMAIL_PRESETS.map((entry) => ({ value: entry.id, label: entry.label }))}
                value={draft.presetId}
              />
            </FormField>
          )}
          <FormField hint="Shown in lists and in Send through." htmlFor={`${id}-name`} label="Name" required>
            <Input
              id={`${id}-name`}
              maxLength={64}
              onChange={(event) => set("name", event.target.value)}
              placeholder="primary-smtp"
              value={draft.name}
            />
          </FormField>
        </FormRow>
        {!editing && preset.regions ? (
          <FormField label={preset.regionLabel ?? "Region"}>
            <Select
              aria-label={preset.regionLabel ?? "Region"}
              onValueChange={chooseRegion}
              options={preset.regions.map((entry) => ({ value: entry.value, label: entry.label }))}
              value={draft.presetRegion}
            />
          </FormField>
        ) : null}
      </FormSection>

      <FormSection title="Account">
        {isSmtp && !showServer ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
            <span className="min-w-0 text-dim">
              Server: <span className="text-paper">{serverSummary}</span>
            </span>
            <Button onClick={() => setShowServer(true)} size="sm" type="button" variant="ghost">
              Change
            </Button>
          </div>
        ) : null}
        {isSmtp && showServer ? (
          <>
            <FormRow>
              <FormField htmlFor={`${id}-host`} label="SMTP host" required>
                <Input
                  id={`${id}-host`}
                  onChange={(event) => set("host", event.target.value)}
                  placeholder="smtp.example.com"
                  value={draft.host}
                />
              </FormField>
              <FormField htmlFor={`${id}-port`} label="SMTP port" required>
                <Input
                  id={`${id}-port`}
                  onChange={(event) => set("port", event.target.value)}
                  placeholder="587"
                  type="number"
                  value={draft.port}
                />
              </FormField>
            </FormRow>
            <FormField
              hint="Auto uses implicit TLS on ports 465 and 2465, and requires STARTTLS on 587 and 2587. Other ports upgrade to TLS when the server offers it."
              label="TLS"
            >
              <Select
                aria-label="TLS mode"
                onValueChange={(value) => set("tls", value as TlsMode)}
                options={tlsOptions}
                value={draft.tls}
              />
            </FormField>
          </>
        ) : null}
        {isSmtp ? (
          <FormField hint={labelPreset?.userHint} htmlFor={`${id}-user`} label={userLabel} required>
            <Input
              autoComplete="off"
              id={`${id}-user`}
              onChange={(event) => set("user", event.target.value)}
              placeholder={labelPreset?.userPlaceholder}
              value={draft.user}
            />
          </FormField>
        ) : null}
        {draft.type === "ses" ? (
          <>
            <FormRow>
              <FormField
                hint="The region of your verified SES identity."
                htmlFor={`${id}-region`}
                label="AWS region"
                required
              >
                <Input
                  id={`${id}-region`}
                  onChange={(event) => set("region", event.target.value)}
                  placeholder="us-east-1"
                  value={draft.region}
                />
              </FormField>
              <FormField
                hint="From an IAM user or role allowed to call ses:SendEmail."
                htmlFor={`${id}-access-key-id`}
                label="Access key ID"
                required
              >
                <Input
                  autoComplete="off"
                  id={`${id}-access-key-id`}
                  onChange={(event) => set("accessKeyId", event.target.value)}
                  placeholder="AKIA..."
                  value={draft.accessKeyId}
                />
              </FormField>
            </FormRow>
            <FormField
              hint="Optional. Applies an SES configuration set to every email."
              htmlFor={`${id}-configuration-set`}
              label="Configuration set"
            >
              <Input
                id={`${id}-configuration-set`}
                onChange={(event) => set("configurationSet", event.target.value)}
                value={draft.configurationSet}
              />
            </FormField>
            <p className="text-xs text-dim">
              Sends through the SES HTTPS API on port 443. No SMTP port or SMTP password is needed.
            </p>
          </>
        ) : null}
        {draft.type === "acs" ? (
          <>
            <FormField
              hint={
                draft.connectionString && !connectionParsed
                  ? "This does not look like a connection string. Enter the endpoint and access key below instead."
                  : "Optional. Paste it from Keys in your Communication Services resource. It fills the endpoint and access key below and is not stored as is."
              }
              htmlFor={`${id}-connection-string`}
              label="Connection string"
            >
              <Input
                autoComplete="off"
                id={`${id}-connection-string`}
                onChange={(event) => setConnectionString(event.target.value)}
                placeholder="endpoint=https://...;accesskey=..."
                type="password"
                value={draft.connectionString}
              />
            </FormField>
            <FormField
              hint="From the resource Overview. Only *.communication.azure.com endpoints are accepted."
              htmlFor={`${id}-endpoint`}
              label="Endpoint"
              required
            >
              <Input
                id={`${id}-endpoint`}
                onChange={(event) => set("endpoint", event.target.value)}
                placeholder="https://your-resource.communication.azure.com"
                value={draft.endpoint}
              />
            </FormField>
            <p className="text-xs text-dim">
              Sends through the ACS HTTPS API on port 443. The sender must use a domain connected to the resource.
            </p>
          </>
        ) : null}
        <FormField
          hint={
            editing
              ? `Leave empty to keep the current one.${provider.hasSecret ? "" : " None is stored yet."}`
              : (labelPreset?.secretHint ?? "Stored encrypted. You will not see it again.")
          }
          htmlFor={`${id}-secret`}
          label={editing ? `New ${secretLabel.toLowerCase()}` : secretLabel}
          required={!editing}
        >
          <Input
            autoComplete="new-password"
            id={`${id}-secret`}
            onChange={(event) => set("secret", event.target.value)}
            type="password"
            value={draft.secret}
          />
        </FormField>
      </FormSection>

      <FormSection title="Sender">
        <FormField
          hint={
            needsDefaultSender(draft)
              ? "Required: this service has no address to fall back on. The From address for test sends and for emails sent without one. Use an address on a verified sender domain."
              : "The From address for test sends and for emails sent without one. Empty uses the SMTP login. Use an address on a verified sender domain."
          }
          htmlFor={`${id}-from`}
          label="Default sender"
          required={needsDefaultSender(draft)}
        >
          <Input
            id={`${id}-from`}
            onChange={(event) => set("defaultFrom", event.target.value)}
            placeholder="noreply@your-domain.com"
            type="email"
            value={draft.defaultFrom}
          />
        </FormField>
      </FormSection>

      <FormSection title="Delivery">
        <FormRow>
          <FormField hint="Lower numbers are tried first." htmlFor={`${id}-priority`} label="Priority">
            <Input
              id={`${id}-priority`}
              max={1000}
              min={0}
              onChange={(event) => set("priority", event.target.value)}
              type="number"
              value={draft.priority}
            />
          </FormField>
          <div className="flex items-start gap-2.5 sm:pt-7">
            <Checkbox
              aria-labelledby={`${id}-enabled`}
              checked={draft.enabled}
              onCheckedChange={(checked) => set("enabled", checked)}
            />
            <div className="grid gap-0.5">
              <span className="text-sm font-medium" id={`${id}-enabled`}>
                Enabled
              </span>
              <span className="text-xs text-dim">Disabled providers are skipped when sending. You can still test them.</span>
            </div>
          </div>
        </FormRow>
      </FormSection>
    </FormModal>
  );
}

function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function providerTarget(item: TenantProvider): string {
  if (item.type === "resend") return item.config.endpoint ?? "api.resend.com";
  if (item.type === "ses") return `SES ${item.config.region ?? ""}`;
  if (item.type === "acs") return hostOf(item.config.endpoint);
  return `${item.config.user ?? ""} @ ${item.config.host ?? ""}:${item.config.port ?? ""}`;
}

/** The tenant's own email providers. Shown on the Email page. */
export function ProvidersCard({
  client,
  cacheKey,
  userEmail = "",
}: {
  client: ApiClient;
  cacheKey: string;
  /** Prefills the recipient of a test send. */
  userEmail?: string;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const key = ["tenant", cacheKey, "providers"];
  const providersQuery = useQuery({ queryKey: key, queryFn: () => client.tenantProviders() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const modal = useModal<TenantProvider>();
  const testModal = useModal<TenantProvider>();
  const [added, setAdded] = useState<TenantProvider | null>(null);

  const toggle = useMutation({
    mutationFn: (item: TenantProvider) =>
      client.updateTenantProvider(item.id, { enabled: !item.enabled }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (item: TenantProvider) => client.removeTenantProvider(item.id),
    onSuccess: invalidate,
  });

  const providers = providersQuery.data?.providers ?? [];
  const addButton = (
    <Button onClick={() => modal.show(null)}>
      <PlusIcon data-icon="inline-start" />
      Add provider
    </Button>
  );

  return (
    <SectionCard
      action={addButton}
      description="Your own SMTP, Resend, Amazon SES or Azure accounts, tried in priority order (lowest first). Secrets are encrypted and never shown again."
      title="Email providers"
    >
      <ErrorLine error={toggle.error ?? remove.error ?? providersQuery.error} />
      {added ? (
        <Alert variant="success">
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
            <AlertDescription>{added.name} was added. Send a test email to check that it works.</AlertDescription>
            <div className="flex gap-2">
              <Button
                onClick={() => {
                  testModal.show(added);
                  setAdded(null);
                }}
                size="sm"
              >
                <SendIcon data-icon="inline-start" />
                Send a test email
              </Button>
              <Button onClick={() => setAdded(null)} size="sm" variant="ghost">
                Later
              </Button>
            </div>
          </div>
        </Alert>
      ) : null}
      <ResourceTable
        actions={(item) => [
          { label: "Send test", icon: <SendIcon />, onSelect: () => testModal.show(item) },
          { label: "Edit", icon: <PencilIcon />, onSelect: () => modal.show(item) },
          {
            label: item.enabled ? "Disable" : "Enable",
            icon: <PowerIcon />,
            disabled: toggle.isPending,
            onSelect: () => toggle.mutate(item),
          },
          {
            label: "Delete",
            icon: <Trash2Icon />,
            destructive: true,
            disabled: remove.isPending,
            onSelect: async () => {
              const ok = await confirm({
                title: `Delete ${item.name}?`,
                description: "Emails will no longer go through this account. Its stored secret is deleted too.",
                confirmLabel: "Delete provider",
              });
              if (ok) remove.mutate(item);
            },
          },
        ]}
        aria-label="Email providers"
        columns={[
          {
            id: "type",
            header: "Type",
            className: "w-[150px]",
            cell: (item) => matchPreset(item)?.label ?? providerTypeLabel[item.type] ?? item.type,
          },
          {
            id: "target",
            header: "Target",
            cell: (item) => <span className="text-dim">{providerTarget(item)}</span>,
          },
          {
            id: "priority",
            header: "Priority",
            className: "w-[90px]",
            align: "end",
            cell: (item) => <span className="tabular-nums">{item.priority}</span>,
          },
          {
            id: "status",
            header: "Status",
            className: "w-[110px]",
            cell: (item) =>
              item.enabled ? <Badge variant="success">Enabled</Badge> : <Badge variant="secondary">Disabled</Badge>,
          },
        ]}
        empty={{
          title: "No email providers yet",
          description:
            "Add an account at SendGrid, Mailgun, Postmark, Amazon SES, Google, Microsoft 365, Resend, Azure or any SMTP server. Until then, emails use the platform's providers if this tenant allows it.",
          action: addButton,
        }}
        loading={providersQuery.isLoading}
        onRowClick={(item) => modal.show(item)}
        rows={providers}
        primary={{ id: "name", header: "Name", className: "w-[26%]", cell: (item) => item.name }}
        rowKey={(item) => item.id}
        rowLabel={(item) => item.name}
      />
      {modal.key > 0 ? (
        <ProviderModal
          cacheKey={cacheKey}
          client={client}
          key={modal.key}
          onCreated={setAdded}
          onOpenChange={modal.onOpenChange}
          open={modal.open}
          provider={modal.target}
        />
      ) : null}
      {testModal.key > 0 && testModal.target ? (
        <ProviderTestModal
          cacheKey={cacheKey}
          client={client}
          defaultTo={userEmail}
          key={`test-${testModal.key}`}
          onOpenChange={testModal.onOpenChange}
          open={testModal.open}
          provider={testModal.target}
        />
      ) : null}
    </SectionCard>
  );
}

// ---------------------------------------------------------------- members

/** Email + role form, shared by "Add member" and "Invite member". */
function PersonModal({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  pendingLabel,
  roles,
  pending,
  error,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  submitLabel: string;
  pendingLabel: string;
  roles: TenantRole[];
  pending: boolean;
  error: unknown;
  onSubmit: (input: { email: string; role: TenantRole }) => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TenantRole>("member");

  return (
    <FormModal
      canSubmit={email.trim().length > 0}
      description={description}
      error={errorText(error)}
      onOpenChange={onOpenChange}
      onSubmit={() => onSubmit({ email: email.trim(), role })}
      open={open}
      pending={pending}
      pendingLabel={pendingLabel}
      submitLabel={submitLabel}
      title={title}
    >
      <FormField htmlFor={`${id}-email`} label="Email" required>
        <Input
          autoComplete="off"
          autoFocus
          id={`${id}-email`}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="person@example.com"
          type="email"
          value={email}
        />
      </FormField>
      <FormField label="Role">
        <Select
          aria-label="Role"
          onValueChange={(value) => setRole(value as TenantRole)}
          options={roleOptions(roles)}
          value={role}
        />
      </FormField>
    </FormModal>
  );
}

function AddMemberModal({
  client,
  cacheKey,
  roles,
  open,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  roles: TenantRole[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const add = useMutation({
    mutationFn: (input: { email: string; role: TenantRole }) => client.addTenantMember(input),
    onSuccess: async () => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "members"] });
    },
  });

  return (
    <PersonModal
      description="Adds someone who already has an account. To reach anyone else, send an invitation."
      error={add.error}
      onOpenChange={onOpenChange}
      onSubmit={(input) => add.mutate(input)}
      open={open}
      pending={add.isPending}
      pendingLabel="Adding..."
      roles={roles}
      submitLabel="Add member"
      title="Add member"
    />
  );
}

function MemberRoleModal({
  client,
  cacheKey,
  member,
  roles,
  open,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  member: TenantMember;
  roles: TenantRole[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<TenantRole>(member.role);
  const changeRole = useMutation({
    mutationFn: (next: TenantRole) => client.updateTenantMember(member.userId, next),
    onSuccess: async () => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "members"] });
    },
  });

  return (
    <FormModal
      canSubmit={role !== member.role}
      description={`Choose what ${member.name ?? member.email} can do in this tenant.`}
      error={errorText(changeRole.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => changeRole.mutate(role)}
      open={open}
      pending={changeRole.isPending}
      size="sm"
      submitLabel="Save role"
      title="Change role"
    >
      <FormField
        hint="Admins manage domains, providers and people. Owners can also grant ownership."
        label="Role"
      >
        <Select
          aria-label={`Role for ${member.email}`}
          onValueChange={(value) => setRole(value as TenantRole)}
          options={roleOptions(roles.includes(member.role) ? roles : [...roles, member.role])}
          value={role}
        />
      </FormField>
    </FormModal>
  );
}

function MembersCard({
  client,
  cacheKey,
  session,
}: {
  client: ApiClient;
  cacheKey: string;
  session: AuthSession;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const key = ["tenant", cacheKey, "members"];
  const membersQuery = useQuery({ queryKey: key, queryFn: () => client.tenantMembers() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const canGrantOwner = session.platformAdmin || session.tenant?.role === "owner";
  const roles = rolesFor(session);
  const addModal = useModal<never>();
  const roleModal = useModal<TenantMember>();

  const remove = useMutation({
    mutationFn: (userId: string) => client.removeTenantMember(userId),
    onSuccess: invalidate,
  });

  const members = membersQuery.data?.members ?? [];
  const addButton = (
    <Button onClick={() => addModal.show()}>
      <PlusIcon data-icon="inline-start" />
      Add member
    </Button>
  );

  return (
    <SectionCard
      action={addButton}
      className="scroll-mt-24"
      id={membersSectionId}
      description="Removing a member revokes the API keys they created for this tenant."
      title="Members"
    >
      <ErrorLine error={remove.error ?? membersQuery.error} />
      <ResourceTable
        actions={(member) => [
          {
            label: "Change role",
            icon: <UserCogIcon />,
            disabled: member.role === "owner" && !canGrantOwner,
            onSelect: () => roleModal.show(member),
          },
          {
            label: "Remove",
            icon: <Trash2Icon />,
            destructive: true,
            disabled: remove.isPending || member.userId === session.user.id,
            onSelect: async () => {
              const ok = await confirm({
                title: `Remove ${member.name ?? member.email}?`,
                description: `They lose access to this tenant, and the ${member.apiKeyCount === 1 ? "API key" : `${member.apiKeyCount} API keys`} they created ${member.apiKeyCount === 1 ? "is" : "are"} revoked.`,
                confirmLabel: "Remove member",
              });
              if (ok) remove.mutate(member.userId);
            },
          },
        ]}
        aria-label="Members"
        columns={[
          {
            id: "role",
            header: "Role",
            className: "w-[110px]",
            cell: (member) => (
              <Badge variant={member.role === "member" ? "secondary" : "outline"}>{roleLabel[member.role]}</Badge>
            ),
          },
          {
            id: "keys",
            header: "API keys",
            className: "w-[100px]",
            align: "end",
            cell: (member) => <span className="tabular-nums">{member.apiKeyCount}</span>,
          },
          {
            id: "joined",
            header: "Joined",
            className: "w-[130px]",
            hideOnCard: true,
            cell: (member) => <span className="text-dim">{formatDate(member.joinedAt)}</span>,
          },
        ]}
        empty={{ title: "No members", action: addButton }}
        loading={membersQuery.isLoading}
        rows={members}
        primary={{
          id: "member",
          header: "Member",
          cell: (member) => (
            <div className="min-w-0">
              <div className="truncate font-medium">
                {member.name ?? member.email}
                {member.userId === session.user.id ? <span className="ml-1.5 text-xs text-dim">(you)</span> : null}
              </div>
              {member.name ? <div className="truncate text-xs font-normal text-dim">{member.email}</div> : null}
            </div>
          ),
        }}
        rowKey={(member) => member.userId}
        rowLabel={(member) => member.email}
      />
      {addModal.key > 0 ? (
        <AddMemberModal
          cacheKey={cacheKey}
          client={client}
          key={addModal.key}
          onOpenChange={addModal.onOpenChange}
          open={addModal.open}
          roles={roles}
        />
      ) : null}
      {roleModal.target ? (
        <MemberRoleModal
          cacheKey={cacheKey}
          client={client}
          key={roleModal.key}
          member={roleModal.target}
          onOpenChange={roleModal.onOpenChange}
          open={roleModal.open}
          roles={roles}
        />
      ) : null}
    </SectionCard>
  );
}

// ---------------------------------------------------------------- invitations

function InviteModal({
  client,
  cacheKey,
  roles,
  open,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  roles: TenantRole[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const invite = useMutation({
    mutationFn: (input: { email: string; role: TenantRole }) => client.inviteTenantMember(input),
    onSuccess: async () => {
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["tenant", cacheKey, "invitations"] });
    },
  });

  return (
    <PersonModal
      description="They get a link to sign in or create an account and join."
      error={invite.error}
      onOpenChange={onOpenChange}
      onSubmit={(input) => invite.mutate(input)}
      open={open}
      pending={invite.isPending}
      pendingLabel="Sending..."
      roles={roles}
      submitLabel="Send invite"
      title="Invite member"
    />
  );
}

function InvitationsCard({
  client,
  cacheKey,
  session,
}: {
  client: ApiClient;
  cacheKey: string;
  session: AuthSession;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const key = ["tenant", cacheKey, "invitations"];
  const invitationsQuery = useQuery({ queryKey: key, queryFn: () => client.tenantInvitations() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const roles = rolesFor(session);
  const modal = useModal<never>();
  // Invitations record who invited, so the API only accepts them from a signed-in account.
  const signedIn = session.method === "session";

  const cancel = useMutation({
    mutationFn: (id: string) => client.cancelTenantInvitation(id),
    onSuccess: invalidate,
  });

  const invitations = invitationsQuery.data?.invitations ?? [];
  const inviteButton = signedIn ? (
    <Button onClick={() => modal.show()}>
      <MailIcon data-icon="inline-start" />
      Invite member
    </Button>
  ) : undefined;

  return (
    <SectionCard
      action={inviteButton}
      description="Invite people by email. They get a link to sign in or create an account and join."
      title="Invitations"
    >
      {signedIn ? null : (
        <p className="text-sm text-dim">
          Invitations are sent from a signed-in account. Sign in with your email, Google or GitHub to invite
          people. API keys can only list them.
        </p>
      )}
      <ErrorLine error={cancel.error ?? invitationsQuery.error} />
      <ResourceTable
        actions={(invitation: TenantInvitation) => [
          {
            label: "Cancel invitation",
            icon: <XIcon />,
            destructive: true,
            disabled: !signedIn || cancel.isPending,
            onSelect: async () => {
              const ok = await confirm({
                title: "Cancel invitation?",
                description: `The link sent to ${invitation.email} stops working. You can invite them again later.`,
                confirmLabel: "Cancel invitation",
              });
              if (ok) cancel.mutate(invitation.id);
            },
          },
        ]}
        aria-label="Pending invitations"
        columns={[
          {
            id: "role",
            header: "Role",
            className: "w-[110px]",
            cell: (invitation) => <Badge variant="secondary">{roleLabel[invitation.role]}</Badge>,
          },
          {
            id: "expires",
            header: "Expires",
            className: "w-[190px]",
            cell: (invitation) => (
              <span className="text-dim">{new Date(invitation.expiresAt).toLocaleString()}</span>
            ),
          },
        ]}
        empty={{
          title: "No pending invitations",
          description: signedIn
            ? "Invite someone by email to give them access to this tenant."
            : "Sign in with your account to invite people.",
          ...(inviteButton ? { action: inviteButton } : {}),
        }}
        loading={invitationsQuery.isLoading}
        rows={invitations}
        primary={{ id: "email", header: "Email", cell: (invitation) => invitation.email }}
        rowKey={(invitation) => invitation.id}
        rowLabel={(invitation) => invitation.email}
      />
      {modal.key > 0 ? (
        <InviteModal
          cacheKey={cacheKey}
          client={client}
          key={modal.key}
          onOpenChange={modal.onOpenChange}
          open={modal.open}
          roles={roles}
        />
      ) : null}
    </SectionCard>
  );
}

export function TenantPage({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>
          You are not in a tenant yet. Create one from the tenant menu in the header.
        </AlertDescription>
      </Alert>
    );
  }

  return <TenantSections cacheKey={cacheKey} client={client} session={session} />;
}

/** Where a setup step leads: the Email page, or the members list below. */
type StepTarget = "email" | "members";


function openStep(target: StepTarget) {
  if (target === "email") {
    window.location.hash = dashboardPagePath("email");
    return;
  }
  const section = document.getElementById(membersSectionId);
  section?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  section?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}

/**
 * What a tenant still has to set up before it can send, worked out from the
 * same queries the Email page and the cards below use (so nothing is fetched
 * twice).
 */
function TenantSummary({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  const tenantQuery = useQuery({
    queryKey: ["tenant", cacheKey, "current"],
    queryFn: () => client.currentTenant(),
  });
  const domainsQuery = useQuery({
    queryKey: ["tenant", cacheKey, "domains"],
    queryFn: () => client.tenantDomains(),
  });
  const providersQuery = useQuery({
    queryKey: ["tenant", cacheKey, "providers"],
    queryFn: () => client.tenantProviders(),
  });
  const membersQuery = useQuery({
    queryKey: ["tenant", cacheKey, "members"],
    queryFn: () => client.tenantMembers(),
  });

  const tenant = tenantQuery.data;
  const settings = tenant?.settings ?? {};
  const domains = domainsQuery.data?.domains ?? [];
  const providers = providersQuery.data?.providers ?? [];
  const members = membersQuery.data?.members ?? [];
  const verifiedDomains = domains.filter((domain) => domain.status === "verified").length;
  const activeProviders = providers.filter((provider) => provider.enabled).length;
  const loading = tenantQuery.isLoading || domainsQuery.isLoading || providersQuery.isLoading;

  const steps: Array<{ label: string; detail: string; done: boolean; target: StepTarget }> = [
    {
      label: "Verify a sender domain",
      detail:
        settings.enforceVerifiedDomains === false
          ? "Not required for this tenant: it may send from any address."
          : verifiedDomains > 0
            ? `${verifiedDomains} verified${domains.length > verifiedDomains ? `, ${domains.length - verifiedDomains} waiting for DNS` : ""}.`
            : domains.length > 0
              ? "Added, waiting for the DNS record. Email from it is refused until then."
              : "Email can only be sent from a domain you have proven you own.",
      done: settings.enforceVerifiedDomains === false || verifiedDomains > 0,
      target: "email",
    },
    {
      label: "Connect an email provider",
      detail:
        activeProviders > 0
          ? `${activeProviders} active. Lower priority numbers are tried first.`
          : settings.allowPlatformProviders
            ? "Using the platform's providers. Add your own to send through your account."
            : "No provider yet, so emails from this tenant cannot be delivered.",
      done: activeProviders > 0 || settings.allowPlatformProviders === true,
      target: "email",
    },
    {
      label: "Invite your team",
      detail:
        members.length > 1
          ? `${members.length} members.`
          : "You are the only member. Invite people by email and pick their role.",
      done: members.length > 1,
      target: "members",
    },
  ];
  const remaining = steps.filter((step) => !step.done).length;

  return (
    <Card className="shadow-none">
      <CardHeader className="gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <CardTitle className="truncate text-xl">{tenant?.name ?? session.tenant?.name}</CardTitle>
          <CardDescription className="mt-1">
            <code className="font-mono text-[12.5px]">{tenant?.slug ?? session.tenant?.slug}</code>
            {" · "}
            You are {session.platformAdmin ? "a platform admin" : `its ${session.tenant?.role}`}.
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          {tenant?.status === "suspended" ? <Badge variant="destructive">Suspended</Badge> : null}
          {!loading ? (
            <Badge variant={remaining === 0 ? "default" : "outline"}>
              {remaining === 0 ? "Ready to send" : `${remaining} step${remaining === 1 ? "" : "s"} left`}
            </Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="@container/steps">
        <ErrorLine error={tenantQuery.error} />
        <ol className="grid gap-2 @2xl/steps:grid-cols-3">
          {steps.map((step) => (
            <li key={step.label}>
              <Button
                className="h-full w-full items-start justify-start gap-3 p-3 text-left font-normal whitespace-normal data-[hovered]:border-signal/60"
                onPress={() => openStep(step.target)}
                type="button"
                variant="outline"
              >
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border ${
                    step.done ? "border-signal bg-signal text-ink" : "border-line text-transparent"
                  }`}
                >
                  <CheckIcon className="size-3" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">
                    {step.label}
                    <span className="sr-only">{step.done ? " (done)" : " (to do)"}</span>
                  </span>
                  <span className="mt-1 block text-[13px] leading-snug text-muted-foreground">
                    {loading ? "Checking..." : step.detail}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

/** Points to the Email page, where domains, providers and test sends now live. */
function SendingLink() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3">
      <p className="flex min-w-0 items-center gap-2.5 text-sm text-dim">
        <MailIcon aria-hidden="true" className="size-4 shrink-0 text-faint" />
        <span>Sending is managed on the Email page: sender domains, email providers and test sends.</span>
      </p>
      <Button href={dashboardPagePath("email")} size="sm" variant="outline">
        Open Email
        <ArrowRightIcon data-icon="inline-end" />
      </Button>
    </div>
  );
}

function settingValue(value: boolean | number | undefined, on = "Allowed", off = "Not allowed"): string {
  if (value === undefined) return "Platform default";
  if (typeof value === "number") return `${value.toLocaleString("en")} per minute`;
  return value ? on : off;
}

/** The tenant's limits and sending rules, read-only. */
function TenantSettingsCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const tenantQuery = useQuery({
    queryKey: ["tenant", cacheKey, "current"],
    queryFn: () => client.currentTenant(),
  });
  const settings = tenantQuery.data?.settings ?? {};
  const rows: Array<[string, string]> = [
    ["API requests", settingValue(settings.requestsPerMinute)],
    ["Emails", settingValue(settings.emailsPerMinute)],
    ["Verified sender domain", settingValue(settings.enforceVerifiedDomains, "Required", "Not required")],
    ["Platform email providers", settingValue(settings.allowPlatformProviders)],
    ["SMTP details in a send request", settingValue(settings.allowAdhocSmtp)],
  ];

  return (
    <SectionCard description="Rate limits and sending rules that apply to this tenant." title="Tenant settings">
      {tenantQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm">
          {rows.map(([label, value]) => (
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-line pb-2 last:border-0 last:pb-0" key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </SectionCard>
  );
}

function TenantSections({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  return (
    <div className="grid min-w-0 gap-4">
      <TenantSummary cacheKey={cacheKey} client={client} session={session} />
      <SendingLink />
      <MembersCard cacheKey={cacheKey} client={client} session={session} />
      <InvitationsCard cacheKey={cacheKey} client={client} session={session} />
      <TenantSettingsCard cacheKey={cacheKey} client={client} />
    </div>
  );
}

/**
 * Header control to switch the tenant the dashboard acts on, or create one.
 * API-key sessions are bound to a single tenant, so they only see its name.
 */
export function TenantSwitcher({
  client,
  session,
  onSwitch,
  className,
}: {
  client: ApiClient;
  session: AuthSession;
  onSwitch: (tenant: string) => Promise<void>;
  /** Width of the dropdown; the header default is 180px from sm up. */
  className?: string;
}) {
  const fixed = session.method === "api_key";
  const nameId = useId();
  const tenantsQuery = useQuery({
    queryKey: ["tenants", sessionCacheId(session), session.platformAdmin],
    queryFn: () => client.tenants(session.platformAdmin),
    enabled: !fixed,
  });
  const create = useMutation({
    mutationFn: (name: string) => client.createTenant({ name }),
    onSuccess: async (tenant) => {
      setNaming(false);
      setNewName("");
      await tenantsQuery.refetch();
      await onSwitch(tenant.slug);
    },
  });
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");

  if (fixed) {
    return session.tenant ? (
      <Badge className="max-w-full truncate" variant="secondary">
        {session.tenant.name}
      </Badge>
    ) : null;
  }

  const tenants = tenantsQuery.data?.tenants ?? [];
  const current = session.tenant?.slug ?? "";
  const options = tenants.some((tenant) => tenant.slug === current) || !session.tenant
    ? tenants
    : [...tenants, { ...session.tenant, status: "active" as const }];

  return (
    <>
      <Select
        aria-label="Tenant"
        className={className ?? "w-full sm:w-[180px]"}
        disabled={create.isPending}
        onValueChange={(value) => {
          if (value === NEW_TENANT) {
            create.reset();
            setNewName("");
            setNaming(true);
            return;
          }
          if (value !== current) void onSwitch(value);
        }}
        options={[
          ...options.map((tenant) => ({ value: tenant.slug, label: tenant.name })),
          { value: NEW_TENANT, label: "+ New tenant" },
        ]}
        placeholder="No tenant"
        value={current}
      />
      <FormModal
        canSubmit={newName.trim().length > 0}
        description="A separate workspace with its own domains, providers, members and keys."
        error={errorText(create.error)}
        onOpenChange={setNaming}
        onSubmit={() => create.mutate(newName.trim())}
        open={naming}
        pending={create.isPending}
        pendingLabel="Creating..."
        size="sm"
        submitLabel="Create tenant"
        title="New tenant"
      >
        <FormField htmlFor={nameId} label="Tenant name" required>
          <Input
            autoFocus
            id={nameId}
            maxLength={80}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="Acme Inc."
            value={newName}
          />
        </FormField>
      </FormModal>
    </>
  );
}
