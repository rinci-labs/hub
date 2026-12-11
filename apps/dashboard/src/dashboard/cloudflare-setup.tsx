import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";

import type { ApiClient, AuthSession } from "@/api";
import {
  cloudflareApi,
  type CloudflareApi,
  type CloudflareSetupStatus,
  type CloudflareTokenResult,
} from "@/cloudflare-api";
import { FormField, FormModal, FormRow, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { docsPath } from "@/paths";
import { cn } from "@/lib/utils";

// ----------------------------------------------------------------- helpers

export const TOKEN_PAGE_URL = "https://dash.cloudflare.com/profile/api-tokens";
export const TUNNEL_COMMAND = "docker compose --profile tunnel up -d";
export const TLS_COMMAND = "docker compose -f compose.yaml -f compose.tls.yaml up -d";

export const TOKEN_PERMISSIONS = [
  "Account: Cloudflare Tunnel Edit",
  "Account: Turnstile Edit",
  "Zone: DNS Edit",
  "Zone: Zone Read",
];

/** One DNS label or several, lowercase, no leading or trailing dash. */
const subdomainPattern = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;

export type StepState = "done" | "current" | "pending";

const STEP_TITLES = ["Connect", "Domain", "Make it reachable", "Bot protection", "Finish"] as const;

const STATE_LABELS: Record<StepState, string> = { done: "Done", current: "Current", pending: "Pending" };

/** Done flags of the five steps; each needs the one before it. */
export function stepsDone(status: CloudflareSetupStatus): boolean[] {
  const connected = status.connected;
  const target = connected && Boolean(status.zone && status.hostname);
  const reachable = target && Boolean(status.tunnel || status.dns);
  const turnstile = reachable && Boolean(status.turnstile);
  const finished = turnstile && status.publicUrlMatchesHostname;
  return [connected, target, reachable, turnstile, finished];
}

export function stepStates(done: boolean[]): StepState[] {
  const current = done.indexOf(false);
  return done.map((isDone, index) => (isDone ? "done" : index === current ? "current" : "pending"));
}

/** The part of `hostname` before `.zone`; "" for the apex. */
export function subdomainOf(hostname: string | null, zone: string | null): string {
  if (!hostname || !zone) return "";
  if (hostname === zone) return "";
  return hostname.endsWith(`.${zone}`) ? hostname.slice(0, -(zone.length + 1)) : "";
}

/** `hub` + `example.com` -> `hub.example.com`; empty -> the apex. A typed full name is accepted too. */
export function joinHostname(subdomain: string, zone: string): string {
  let sub = subdomain.trim().toLowerCase().replace(/\.$/, "");
  if (sub === zone) sub = "";
  else if (sub.endsWith(`.${zone}`)) sub = sub.slice(0, -(zone.length + 1));
  return sub ? `${sub}.${zone}` : zone;
}

function subdomainError(subdomain: string, zone: string): string | null {
  const hostname = joinHostname(subdomain, zone);
  const sub = hostname === zone ? "" : hostname.slice(0, -(zone.length + 1));
  if (sub && !subdomainPattern.test(sub)) return "Letters, digits and dashes, with dots between labels.";
  if (hostname.length > 253) return "The full name is too long.";
  return null;
}

/** `.env` lines (`KEY=value`) apart from commands. */
export function splitNextSteps(steps: string[]): { env: string[]; commands: string[] } {
  const env = steps.filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line.trim()));
  const commands = steps.filter((line) => !env.includes(line));
  return { env, commands };
}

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

function StateBadge({ state }: { state: StepState }) {
  return (
    <Badge variant={state === "done" ? "default" : state === "current" ? "secondary" : "outline"}>
      {STATE_LABELS[state]}
    </Badge>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex items-center gap-1 font-medium text-paper underline underline-offset-4"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

// ----------------------------------------------------------------- stepper

function Stepper({ states }: { states: StepState[] }) {
  return (
    <nav aria-label="Setup progress">
      <ol className="flex flex-col gap-2 @2xl/cf:flex-row @2xl/cf:gap-3" data-testid="cloudflare-stepper">
        {STEP_TITLES.map((title, index) => {
          const state = states[index] ?? "pending";
          return (
            <li
              aria-current={state === "current" ? "step" : undefined}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm @2xl/cf:flex-1",
                state === "current" && "border-paper/40 bg-muted/30",
                state === "pending" && "text-dim",
              )}
              data-state={state}
              key={title}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium",
                  state === "done" && "border-transparent bg-paper text-ink",
                )}
              >
                {state === "done" ? <CheckIcon className="size-3.5" /> : index + 1}
              </span>
              <span className="min-w-0 truncate">{title}</span>
              <span className="sr-only">{` (${STATE_LABELS[state].toLowerCase()})`}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** One step: a section with its number, title, state and a note while it waits on the previous step. */
function Step({
  index,
  state,
  description,
  children,
}: {
  index: number;
  state: StepState;
  description: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const title = STEP_TITLES[index];
  return (
    <section aria-current={state === "current" ? "step" : undefined} aria-labelledby={id} data-state={state}>
      <SectionCard
        action={<StateBadge state={state} />}
        className={cn(state === "pending" && "opacity-80")}
        description={description}
        title={<span id={id}>{`${index + 1}. ${title}`}</span>}
      >
        {state === "pending" && index > 0 ? (
          <p className="text-xs text-dim">{`Finish step ${index}, ${STEP_TITLES[index - 1]}, first.`}</p>
        ) : null}
        {children}
      </SectionCard>
    </section>
  );
}

// ------------------------------------------------------------- step 1: token

function TokenHelp() {
  return (
    <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">How to create a token</summary>
      <div className="grid gap-2 pt-2 text-dim">
        <p>
          Open <ExternalLink href={TOKEN_PAGE_URL}>API tokens in the Cloudflare dashboard</ExternalLink>, choose Create
          token, then Create Custom Token, and add these permissions:
        </p>
        <ul className="grid list-disc gap-1 pl-5" aria-label="Token permissions">
          {TOKEN_PERMISSIONS.map((permission) => (
            <li key={permission}>{permission}</li>
          ))}
        </ul>
        <p>Limit the account and zone resources to the ones you use for this install.</p>
      </div>
    </details>
  );
}

function ConnectStep({
  state,
  status,
  client,
  onConnected,
  onDisconnected,
}: {
  state: StepState;
  status: CloudflareSetupStatus;
  client: CloudflareApi;
  onConnected: (result: CloudflareTokenResult) => Promise<unknown>;
  onDisconnected: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const [token, setToken] = useState("");
  const connect = useMutation({
    mutationFn: (apiToken: string) => client.connectCloudflare(apiToken),
    onSuccess: async (result) => {
      setToken("");
      await onConnected(result);
    },
  });
  const disconnect = useMutation({
    mutationFn: () => client.disconnectCloudflare(),
    onSuccess: onDisconnected,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (token.trim() && !connect.isPending) connect.mutate(token.trim());
  }

  async function askDisconnect() {
    const ok = await confirm({
      title: "Disconnect Cloudflare?",
      description:
        "The stored API token is deleted. To change the setup later you connect again with a token.",
      confirmLabel: "Disconnect",
    });
    if (ok) disconnect.mutate();
  }

  return (
    <Step
      description="Give the hub a Cloudflare API token. It is stored encrypted and never shown again."
      index={0}
      state={state}
    >
      {status.connected ? (
        <div className="flex flex-col gap-3 @xl/cf:flex-row @xl/cf:items-center @xl/cf:justify-between">
          <p className="text-sm">
            {status.account ? (
              <>
                Connected to <span className="font-medium">{status.account.name}</span>.
              </>
            ) : (
              "Connected. Pick the account in the next step."
            )}
          </p>
          <Button loading={disconnect.isPending} onPress={() => void askDisconnect()} variant="destructive">
            {disconnect.isPending ? "Disconnecting..." : "Disconnect"}
          </Button>
        </div>
      ) : (
        <form className="grid gap-3" noValidate onSubmit={submit}>
          <FormField
            hint="Stored encrypted. It is never shown again, here or in the API."
            htmlFor="cloudflare-token"
            label="API token"
          >
            <Input
              autoComplete="off"
              id="cloudflare-token"
              onChange={(event) => setToken(event.target.value)}
              spellCheck={false}
              type="password"
              value={token}
            />
          </FormField>
          <TokenHelp />
          <Button className="w-fit" disabled={!token.trim()} loading={connect.isPending} type="submit">
            {connect.isPending ? "Connecting..." : "Connect"}
          </Button>
        </form>
      )}
      <ErrorLine error={connect.error ?? disconnect.error} />
    </Step>
  );
}

// ------------------------------------------------------------ step 2: domain

/** Asks for the token again to list accounts and zones (they are not kept after a reload). */
function ReloadChoicesModal({
  open,
  onOpenChange,
  client,
  onLoaded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: CloudflareApi;
  onLoaded: (result: CloudflareTokenResult) => Promise<unknown>;
}) {
  const [token, setToken] = useState("");
  const load = useMutation({
    mutationFn: (apiToken: string) => client.connectCloudflare(apiToken),
    onSuccess: async (result) => {
      setToken("");
      await onLoaded(result);
      onOpenChange(false);
    },
  });
  return (
    <FormModal
      canSubmit={Boolean(token.trim())}
      description="Cloudflare lists accounts and zones only when the token is checked. Enter it again; it replaces the stored one."
      error={errorText(load.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => load.mutate(token.trim())}
      open={open}
      pending={load.isPending}
      pendingLabel="Checking..."
      submitLabel="Load accounts and zones"
      title="Enter the API token again"
    >
      <FormField hint="Stored encrypted and never shown again." htmlFor="cloudflare-token-again" label="API token">
        <Input
          autoComplete="off"
          id="cloudflare-token-again"
          onChange={(event) => setToken(event.target.value)}
          spellCheck={false}
          type="password"
          value={token}
        />
      </FormField>
    </FormModal>
  );
}

function DomainForm({
  status,
  choices,
  enabled,
  client,
  onSaved,
}: {
  status: CloudflareSetupStatus;
  choices: CloudflareTokenResult;
  enabled: boolean;
  client: CloudflareApi;
  onSaved: () => Promise<unknown>;
}) {
  const [accountId, setAccountId] = useState(
    () =>
      (status.account && choices.accounts.some((item) => item.id === status.account?.id) ? status.account.id : null) ??
      (choices.accounts.length === 1 ? choices.accounts[0]!.id : ""),
  );
  const zones = choices.zones.filter((zone) => zone.accountId === accountId);
  const [zoneId, setZoneId] = useState(() => {
    const own = choices.zones.filter((zone) => zone.accountId === accountId);
    if (status.zone && own.some((zone) => zone.id === status.zone?.id)) return status.zone.id;
    return own.length === 1 ? own[0]!.id : "";
  });
  const [subdomain, setSubdomain] = useState(() => subdomainOf(status.hostname, status.zone?.name ?? null));
  const zone = zones.find((item) => item.id === zoneId) ?? null;
  const error = zone ? subdomainError(subdomain, zone.name) : null;
  const hostname = zone ? joinHostname(subdomain, zone.name) : "";

  const save = useMutation({
    mutationFn: () => client.setCloudflareTarget({ accountId, zoneId, hostname }),
    onSuccess: onSaved,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enabled && zone && !error && !save.isPending) save.mutate();
  }

  if (!choices.accounts.length) {
    return (
      <Alert>
        <AlertDescription>
          This token can see no accounts. Check its permissions and account resources, then connect again.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <form className="grid gap-4" noValidate onSubmit={submit}>
      <FormRow>
        <FormField label="Account">
          <Select
            aria-label="Account"
            disabled={!enabled}
            onValueChange={(value) => {
              setAccountId(value);
              const own = choices.zones.filter((item) => item.accountId === value);
              setZoneId(own.length === 1 ? own[0]!.id : "");
            }}
            options={choices.accounts.map((item) => ({ value: item.id, label: item.name }))}
            placeholder="Choose an account"
            value={accountId}
          />
        </FormField>
        <FormField
          hint={accountId && !zones.length ? "No zones in this account that the token can read." : undefined}
          label="Zone"
        >
          <Select
            aria-label="Zone"
            disabled={!enabled || !zones.length}
            onValueChange={setZoneId}
            options={zones.map((item) => ({ value: item.id, label: item.name }))}
            placeholder="Choose a zone"
            value={zoneId}
          />
        </FormField>
      </FormRow>
      <FormField
        error={error}
        hint={
          zone
            ? subdomain.trim()
              ? `The hub will answer at https://${hostname}.`
              : `Empty uses the apex: https://${zone.name}.`
            : "Choose a zone first."
        }
        htmlFor="cloudflare-hostname"
        label="Hostname"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Input
            aria-describedby="cloudflare-zone-suffix"
            aria-invalid={Boolean(error)}
            autoCapitalize="none"
            className="min-w-0 flex-1"
            disabled={!enabled || !zone}
            id="cloudflare-hostname"
            onChange={(event) => setSubdomain(event.target.value)}
            placeholder="hub"
            spellCheck={false}
            value={subdomain}
          />
          <span className="shrink-0 font-mono text-sm text-dim" id="cloudflare-zone-suffix">
            {zone ? `.${zone.name}` : ".your-zone"}
          </span>
        </div>
      </FormField>
      <Button className="w-fit" disabled={!enabled || !zone || Boolean(error)} loading={save.isPending} type="submit">
        {save.isPending ? "Saving..." : "Save domain"}
      </Button>
      <ErrorLine error={save.error} />
    </form>
  );
}

function DomainStep({
  state,
  enabled,
  status,
  choices,
  client,
  onChoices,
  onSaved,
}: {
  state: StepState;
  enabled: boolean;
  status: CloudflareSetupStatus;
  choices: CloudflareTokenResult | null;
  client: CloudflareApi;
  onChoices: (result: CloudflareTokenResult) => Promise<unknown>;
  onSaved: () => Promise<unknown>;
}) {
  const [reloadOpen, setReloadOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const targetSet = Boolean(status.zone && status.hostname);
  const showForm = Boolean(choices) && (!targetSet || editing);

  return (
    <Step
      description="Pick the Cloudflare account and zone, and the name the hub answers on."
      index={1}
      state={state}
    >
      {targetSet && !showForm ? (
        <div className="flex flex-col gap-3 @xl/cf:flex-row @xl/cf:items-center @xl/cf:justify-between">
          <dl className="grid gap-1 text-sm">
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-dim">Hostname</dt>
              <dd className="font-mono">{status.hostname}</dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-dim">Zone</dt>
              <dd>{status.zone?.name}</dd>
            </div>
          </dl>
          <Button
            disabled={!enabled}
            onPress={() => (choices ? setEditing(true) : setReloadOpen(true))}
            variant="outline"
          >
            Change domain
          </Button>
        </div>
      ) : null}
      {!targetSet && !choices && enabled ? (
        <Alert>
          <AlertDescription className="grid gap-2">
            <span>Accounts and zones are listed when the token is checked. Enter the token again to see them.</span>
            <Button className="w-fit" onPress={() => setReloadOpen(true)} size="sm" variant="outline">
              Enter token again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {showForm && choices ? (
        <DomainForm
          choices={choices}
          client={client}
          enabled={enabled}
          key={`${status.account?.id ?? ""}:${status.zone?.id ?? ""}:${status.hostname ?? ""}`}
          onSaved={async () => {
            setEditing(false);
            await onSaved();
          }}
          status={status}
        />
      ) : null}
      {!enabled && !choices && !targetSet ? (
        <p className="text-sm text-dim">Account, zone and hostname fields appear once a token is connected.</p>
      ) : null}
      <ReloadChoicesModal
        client={client}
        onLoaded={async (result) => {
          await onChoices(result);
          setEditing(true);
        }}
        onOpenChange={setReloadOpen}
        open={reloadOpen}
      />
    </Step>
  );
}

// --------------------------------------------------------- step 3: reachable

function ChoiceCard({
  title,
  label,
  children,
}: {
  title: string;
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <article aria-labelledby={id} className="grid min-w-0 content-start gap-3 rounded-lg border p-4" data-choice={label}>
      <h3 className="text-sm font-medium" id={id}>
        {title}
      </h3>
      {children}
    </article>
  );
}

function StatusLine({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
      <span className="text-dim">Status:</span>
      {children}
    </div>
  );
}

function ReachableStep({
  state,
  enabled,
  status,
  client,
  onDone,
}: {
  state: StepState;
  enabled: boolean;
  status: CloudflareSetupStatus;
  client: CloudflareApi;
  onDone: () => Promise<unknown>;
}) {
  const [ip, setIp] = useState(() => status.dns?.content ?? "");
  const [proxied, setProxied] = useState(() => status.dns?.proxied ?? true);
  const tunnel = useMutation({ mutationFn: () => client.createCloudflareTunnel(), onSuccess: onDone });
  const dns = useMutation({
    mutationFn: () => client.createCloudflareDns({ ...(ip.trim() ? { ip: ip.trim() } : {}), proxied }),
    onSuccess: onDone,
  });
  const host = status.hostname ?? "your hostname";

  return (
    <Step
      description="Choose how visitors reach this server. One of the two is enough."
      index={2}
      state={state}
    >
      <div className="grid gap-3 @2xl/cf:grid-cols-2">
        <ChoiceCard label="tunnel" title="Cloudflare Tunnel (recommended: no open ports)">
          <p className="text-sm text-dim">
            Creates a tunnel, routes {host} to it and writes the tunnel token for the cloudflared container. The server
            opens no inbound ports; cloudflared connects out to Cloudflare.
          </p>
          <StatusLine>
            {status.tunnel ? (
              <>
                <Badge variant={status.tunnel.status === "healthy" ? "default" : "secondary"}>
                  {status.tunnel.status}
                </Badge>
                <span className="min-w-0 truncate font-mono text-xs">{status.tunnel.name}</span>
              </>
            ) : (
              <Badge variant="outline">Not created</Badge>
            )}
          </StatusLine>
          {status.tunnel && status.tunnelTokenWritten ? (
            <div className="grid gap-1.5">
              <p className="text-xs font-medium text-dim">Start the connector on the server:</p>
              <CodeBlock label="Copy tunnel command" value={TUNNEL_COMMAND} />
            </div>
          ) : null}
          {status.tunnel && !status.tunnelTokenWritten ? (
            <Alert>
              <AlertDescription>
                The tunnel exists but its token was not written for cloudflared. Check that the api container can write
                to the cloudflared-token volume, then run this step again.
              </AlertDescription>
            </Alert>
          ) : null}
          <Button className="w-fit" disabled={!enabled || dns.isPending} loading={tunnel.isPending} onPress={() => tunnel.mutate()}>
            {tunnel.isPending ? "Setting up tunnel..." : status.tunnel ? "Set up tunnel again" : "Create tunnel"}
          </Button>
          <ErrorLine error={tunnel.error} />
        </ChoiceCard>

        <ChoiceCard label="dns" title="DNS record (needs ports 80 and 443 and compose.tls.yaml)">
          <p className="text-sm text-dim">
            Points {host} at this server with an A or AAAA record. Ports 80 and 443 must be open, and the stack must run
            with compose.tls.yaml so the server gets a certificate.
          </p>
          <StatusLine>
            {status.dns ? (
              <>
                <Badge variant="default">{status.dns.type}</Badge>
                <span className="font-mono text-xs">{status.dns.content}</span>
                <Badge variant="outline">{status.dns.proxied ? "Proxied" : "DNS only"}</Badge>
              </>
            ) : (
              <Badge variant="outline">No record</Badge>
            )}
          </StatusLine>
          <FormField
            hint="Optional. Leave empty to use the address the server detects."
            htmlFor="cloudflare-dns-ip"
            label="Server IP address"
          >
            <Input
              disabled={!enabled}
              id="cloudflare-dns-ip"
              inputMode="decimal"
              onChange={(event) => setIp(event.target.value)}
              placeholder="203.0.113.10"
              spellCheck={false}
              value={ip}
            />
          </FormField>
          <div className="flex items-center gap-2">
            <Checkbox
              aria-labelledby="cloudflare-dns-proxied-label"
              checked={proxied}
              disabled={!enabled}
              id="cloudflare-dns-proxied"
              onCheckedChange={setProxied}
            />
            <span className="text-sm" id="cloudflare-dns-proxied-label">
              Proxy through Cloudflare
            </span>
          </div>
          {status.dns ? (
            <div className="grid gap-1.5">
              <p className="text-xs font-medium text-dim">Run the stack with HTTPS:</p>
              <CodeBlock label="Copy TLS command" value={TLS_COMMAND} />
            </div>
          ) : null}
          <Button
            className="w-fit"
            disabled={!enabled || tunnel.isPending}
            loading={dns.isPending}
            onPress={() => dns.mutate()}
            variant={status.dns ? "outline" : "default"}
          >
            {dns.isPending ? "Saving record..." : status.dns ? "Update DNS record" : "Create DNS record"}
          </Button>
          <ErrorLine error={dns.error} />
        </ChoiceCard>
      </div>
    </Step>
  );
}

// -------------------------------------------------------- step 4: turnstile

function TurnstileStep({
  state,
  enabled,
  status,
  client,
  onDone,
}: {
  state: StepState;
  enabled: boolean;
  status: CloudflareSetupStatus;
  client: CloudflareApi;
  onDone: () => Promise<unknown>;
}) {
  const create = useMutation({ mutationFn: () => client.createCloudflareTurnstile(), onSuccess: onDone });
  return (
    <Step
      description={`A Cloudflare Turnstile widget for ${status.hostname ?? "your hostname"}, used as a bot check on sign-in, sign-up and password reset.`}
      index={3}
      state={state}
    >
      {status.turnstile ? (
        <div className="grid gap-2">
          <StatusLine>
            <Badge variant="default">On</Badge>
          </StatusLine>
          <p className="text-xs font-medium text-dim">Site key</p>
          <CodeBlock label="Copy site key" value={status.turnstile.siteKey} />
        </div>
      ) : (
        <>
          <StatusLine>
            <Badge variant="outline">Off</Badge>
          </StatusLine>
          <Button className="w-fit" disabled={!enabled} loading={create.isPending} onPress={() => create.mutate()}>
            {create.isPending ? "Creating widget..." : "Create Turnstile widget"}
          </Button>
        </>
      )}
      <ErrorLine error={create.error} />
    </Step>
  );
}

// ----------------------------------------------------------- step 5: finish

function FinishStep({ state, status }: { state: StepState; status: CloudflareSetupStatus }) {
  const { env, commands } = splitNextSteps(status.nextSteps);
  const mismatch = Boolean(status.hostname) && !status.publicUrlMatchesHostname;
  return (
    <Step
      description="Put the new settings in the server's .env file and restart, so links and sign-in use the new address."
      index={4}
      state={state}
    >
      {mismatch ? (
        <Alert variant="destructive">
          <AlertTitle>The hub still uses {status.publicUrl || "another address"}</AlertTitle>
          <AlertDescription>
            Sign-in on the new address works after you update .env and restart.
          </AlertDescription>
        </Alert>
      ) : null}
      {env.length ? (
        <div className="grid gap-1.5">
          <p className="text-xs font-medium text-dim">Add to .env</p>
          <CodeBlock label="Copy .env lines" value={env.join("\n")} />
        </div>
      ) : null}
      {commands.length ? (
        <div className="grid gap-1.5">
          <p className="text-xs font-medium text-dim">Then run</p>
          {commands.map((command, index) => (
            <CodeBlock key={`${index}:${command}`} label={`Copy command ${index + 1}`} value={command} />
          ))}
        </div>
      ) : null}
      {!env.length && !commands.length ? (
        <p className="text-sm text-dim">Nothing to change yet. The steps appear here as you go.</p>
      ) : null}
    </Step>
  );
}

// ------------------------------------------------------------------ summary

function SummaryCard({ status }: { status: CloudflareSetupStatus }) {
  const rows: Array<[string, ReactNode]> = [
    ["Account", status.account?.name ?? ""],
    ["Address", <span className="font-mono" key="address">{`https://${status.hostname ?? ""}`}</span>],
    [
      "Reachable through",
      status.tunnel
        ? `Cloudflare Tunnel (${status.tunnel.status})`
        : status.dns
          ? `DNS record (${status.dns.type} ${status.dns.content})`
          : "",
    ],
    ["Bot protection", "Turnstile on"],
    ["Public URL in .env", <span className="font-mono" key="public">{status.publicUrl}</span>],
  ];
  return (
    <section aria-label="Setup summary">
      <SectionCard
        action={<Badge variant="default">All set</Badge>}
        description={
          status.publicUrlMatchesHostname
            ? "The hub is published through Cloudflare."
            : "Cloudflare is ready. Update .env and restart to finish (step 5)."
        }
        title="Cloudflare is set up"
      >
        <dl className="grid gap-2 text-sm @xl/cf:grid-cols-[auto_minmax(0,1fr)] @xl/cf:gap-x-6">
          {rows.map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-dim">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </SectionCard>
    </section>
  );
}

// --------------------------------------------------------------------- page

function Intro() {
  return (
    <SectionCard
      description="Publish this install on your own domain with Cloudflare."
      title="Cloudflare setup"
    >
      <div className="grid gap-2 text-sm text-dim">
        <p>
          The wizard connects a Cloudflare API token, picks the hostname, makes the server reachable through a tunnel or
          a DNS record, and adds Turnstile bot protection. Each step uses the Cloudflare API; you can run a step again
          to repair it.
        </p>
        <p>The API token is stored encrypted and is never shown again.</p>
        <p>
          <a className="font-medium text-paper underline underline-offset-4" href={`${docsPath}/self-hosting`}>
            Self-hosting guide
          </a>
        </p>
      </div>
    </SectionCard>
  );
}

export function CloudflareSetupPage({
  cacheKey,
  client,
  session,
}: {
  cacheKey: string;
  client: ApiClient;
  session: AuthSession;
}) {
  const queryClient = useQueryClient();
  const cloudflare = useMemo(() => cloudflareApi(client), [client]);
  const setupKey = ["cloudflare", cacheKey, "setup"];
  const choicesKey = ["cloudflare", cacheKey, "choices"];
  const setupQuery = useQuery({
    queryKey: setupKey,
    queryFn: () => cloudflare.cloudflareSetup(),
    enabled: session.platformAdmin,
  });
  // Accounts and zones from the last token check. Only POST /token lists them,
  // so they live in the query cache (kept while the session lasts, not stored).
  const choicesQuery = useQuery<CloudflareTokenResult | null>({
    queryKey: choicesKey,
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
  });

  if (!session.platformAdmin) {
    return (
      <Alert>
        <AlertDescription>Only platform admins can set up Cloudflare.</AlertDescription>
      </Alert>
    );
  }

  const refresh = () => queryClient.invalidateQueries({ queryKey: setupKey });
  const storeChoices = async (result: CloudflareTokenResult) => {
    queryClient.setQueryData(choicesKey, result);
    await refresh();
  };
  const forgetChoices = async () => {
    queryClient.setQueryData(choicesKey, null);
    await refresh();
  };

  const status = setupQuery.data;
  return (
    <div className="@container/cf grid min-w-0 gap-4">
      <Intro />
      {setupQuery.isPending ? (
        <div aria-busy="true" aria-label="Loading Cloudflare setup" className="grid gap-3">
          <Skeleton className="h-12" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      ) : setupQuery.isError || !status ? (
        <ErrorLine error={setupQuery.error ?? new Error("Could not load the Cloudflare setup.")} />
      ) : (
        <Wizard
          choices={choicesQuery.data ?? null}
          client={cloudflare}
          onChoices={storeChoices}
          onDisconnected={forgetChoices}
          refresh={refresh}
          status={status}
        />
      )}
    </div>
  );
}

function Wizard({
  status,
  choices,
  client,
  refresh,
  onChoices,
  onDisconnected,
}: {
  status: CloudflareSetupStatus;
  choices: CloudflareTokenResult | null;
  client: CloudflareApi;
  refresh: () => Promise<unknown>;
  onChoices: (result: CloudflareTokenResult) => Promise<unknown>;
  onDisconnected: () => Promise<unknown>;
}) {
  const done = stepsDone(status);
  const states = stepStates(done);
  const allSet = Boolean(done[3]);
  return (
    <>
      {allSet ? <SummaryCard status={status} /> : null}
      <Stepper states={states} />
      <ConnectStep
        client={client}
        onConnected={onChoices}
        onDisconnected={onDisconnected}
        state={states[0]!}
        status={status}
      />
      <DomainStep
        choices={choices}
        client={client}
        enabled={Boolean(done[0])}
        onChoices={onChoices}
        onSaved={refresh}
        state={states[1]!}
        status={status}
      />
      <ReachableStep
        client={client}
        enabled={Boolean(done[1])}
        key={`${status.dns?.id ?? ""}`}
        onDone={refresh}
        state={states[2]!}
        status={status}
      />
      <TurnstileStep client={client} enabled={Boolean(done[2])} onDone={refresh} state={states[3]!} status={status} />
      <FinishStep state={states[4]!} status={status} />
    </>
  );
}
