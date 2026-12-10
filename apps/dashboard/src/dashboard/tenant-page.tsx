import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, MailIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { sessionCacheId } from "../api";
import type {
  ApiClient,
  AuthSession,
  CreateTenantProviderInput,
  TenantDomain,
  TenantProvider,
  TenantRole,
} from "../api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const selectClass =
  "h-9 rounded-md border border-input bg-transparent px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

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

function EmptyRow({ columns, children }: { columns: number; children: React.ReactNode }) {
  return (
    <TableRow>
      <TableCell className="py-6 text-center text-sm text-muted-foreground" colSpan={columns}>
        {children}
      </TableCell>
    </TableRow>
  );
}

// ---------------------------------------------------------------- domains

function DomainsCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const queryClient = useQueryClient();
  const [domain, setDomain] = useState("");
  const key = ["tenant", cacheKey, "domains"];
  const domainsQuery = useQuery({ queryKey: key, queryFn: () => client.tenantDomains() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });

  const add = useMutation({
    mutationFn: (value: string) => client.addTenantDomain(value),
    onSuccess: async () => {
      setDomain("");
      await invalidate();
    },
  });
  const verify = useMutation({
    mutationFn: (item: TenantDomain) => client.verifyTenantDomain(item.id),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (item: TenantDomain) => client.removeTenantDomain(item.id),
    onSuccess: invalidate,
  });

  const domains = domainsQuery.data?.domains ?? [];

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Sender domains</CardTitle>
        <CardDescription>
          Emails may only be sent from verified domains. Publish the TXT record, then verify.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (domain.trim()) add.mutate(domain.trim());
          }}
        >
          <Input
            aria-label="Domain"
            className="max-w-xs"
            onChange={(event) => setDomain(event.target.value)}
            placeholder="example.com"
            value={domain}
          />
          <Button disabled={add.isPending || !domain.trim()} type="submit">
            <PlusIcon data-icon="inline-start" />
            Add domain
          </Button>
        </form>
        <ErrorLine error={add.error ?? verify.error ?? remove.error ?? domainsQuery.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Domain</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>DNS record</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {domains.length === 0 ? (
              <EmptyRow columns={4}>No domains yet.</EmptyRow>
            ) : (
              domains.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.domain}</TableCell>
                  <TableCell>
                    <Badge variant={item.status === "verified" ? "outline" : "secondary"}>
                      {item.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[360px] font-mono text-xs break-all text-muted-foreground">
                    {item.status === "verified" ? (
                      "—"
                    ) : (
                      <>
                        TXT {item.verification.name}
                        <br />
                        {item.verification.value}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      {item.status === "pending" ? (
                        <Button
                          disabled={verify.isPending}
                          onClick={() => verify.mutate(item)}
                          size="sm"
                          variant="outline"
                        >
                          <CheckIcon data-icon="inline-start" />
                          Verify
                        </Button>
                      ) : null}
                      <Button
                        aria-label={`Remove ${item.domain}`}
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm(`Remove ${item.domain}? Emails from it will be rejected.`)) {
                            remove.mutate(item);
                          }
                        }}
                        size="icon"
                        variant="ghost"
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- providers

const emptyProvider: CreateTenantProviderInput = {
  name: "",
  type: "smtp",
  priority: 0,
  config: { host: "", port: 587, user: "", defaultFrom: "" },
  secret: "",
};

function ProvidersCard({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<CreateTenantProviderInput>(emptyProvider);
  const key = ["tenant", cacheKey, "providers"];
  const providersQuery = useQuery({ queryKey: key, queryFn: () => client.tenantProviders() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });

  const create = useMutation({
    mutationFn: (input: CreateTenantProviderInput) => {
      const config = Object.fromEntries(
        Object.entries(input.config).filter(([, value]) => value !== "" && value !== undefined),
      );
      return client.createTenantProvider({ ...input, config });
    },
    onSuccess: async () => {
      setDraft(emptyProvider);
      await invalidate();
    },
  });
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
  const isResend = draft.type === "resend";
  const setConfig = (field: keyof CreateTenantProviderInput["config"], value: string | number) =>
    setDraft((current) => ({ ...current, config: { ...current.config, [field]: value } }));

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Email providers</CardTitle>
        <CardDescription>
          Your own SMTP or Resend accounts, tried in priority order (lowest first). Secrets are
          encrypted and never shown again.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate(draft);
          }}
        >
          <Input
            aria-label="Provider name"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            placeholder="Name (e.g. primary-smtp)"
            required
            value={draft.name}
          />
          <select
            aria-label="Provider type"
            className={selectClass}
            onChange={(event) =>
              setDraft({ ...draft, type: event.target.value as CreateTenantProviderInput["type"] })
            }
            value={draft.type}
          >
            <option value="smtp">SMTP</option>
            <option value="zoho">Zoho SMTP</option>
            <option value="resend">Resend</option>
          </select>
          <Input
            aria-label="Priority"
            min={0}
            onChange={(event) => setDraft({ ...draft, priority: Number(event.target.value) })}
            placeholder="Priority"
            type="number"
            value={draft.priority ?? 0}
          />
          <Input
            aria-label="Default sender"
            onChange={(event) => setConfig("defaultFrom", event.target.value)}
            placeholder="Default from (noreply@your-domain)"
            value={draft.config.defaultFrom ?? ""}
          />
          {isResend ? null : (
            <>
              <Input
                aria-label="SMTP host"
                onChange={(event) => setConfig("host", event.target.value)}
                placeholder="smtp.example.com"
                required
                value={draft.config.host ?? ""}
              />
              <Input
                aria-label="SMTP port"
                onChange={(event) => setConfig("port", Number(event.target.value))}
                placeholder="587"
                required
                type="number"
                value={draft.config.port ?? ""}
              />
              <Input
                aria-label="SMTP user"
                onChange={(event) => setConfig("user", event.target.value)}
                placeholder="SMTP username"
                required
                value={draft.config.user ?? ""}
              />
            </>
          )}
          <Input
            aria-label={isResend ? "Resend API key" : "SMTP password"}
            autoComplete="new-password"
            onChange={(event) => setDraft({ ...draft, secret: event.target.value })}
            placeholder={isResend ? "Resend API key" : "SMTP password"}
            required
            type="password"
            value={draft.secret}
          />
          <Button className="sm:col-span-2 lg:col-span-1" disabled={create.isPending} type="submit">
            <PlusIcon data-icon="inline-start" />
            Add provider
          </Button>
        </form>
        <ErrorLine error={create.error ?? toggle.error ?? remove.error ?? providersQuery.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {providers.length === 0 ? (
              <EmptyRow columns={5}>No providers. Emails use the platform providers only if allowed.</EmptyRow>
            ) : (
              providers.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.name}</TableCell>
                  <TableCell>{item.type}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {item.type === "resend"
                      ? (item.config.endpoint ?? "api.resend.com")
                      : `${item.config.user ?? ""} @ ${item.config.host ?? ""}:${item.config.port ?? ""}`}
                  </TableCell>
                  <TableCell className="tabular-nums">{item.priority}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        disabled={toggle.isPending}
                        onClick={() => toggle.mutate(item)}
                        size="sm"
                        variant="outline"
                      >
                        {item.enabled ? "Disable" : "Enable"}
                      </Button>
                      <Button
                        aria-label={`Delete ${item.name}`}
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm(`Delete provider ${item.name}?`)) remove.mutate(item);
                        }}
                        size="icon"
                        variant="ghost"
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- members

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
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TenantRole>("member");
  const key = ["tenant", cacheKey, "members"];
  const membersQuery = useQuery({ queryKey: key, queryFn: () => client.tenantMembers() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const canGrantOwner = session.platformAdmin || session.tenant?.role === "owner";

  const add = useMutation({
    mutationFn: () => client.addTenantMember({ email: email.trim(), role }),
    onSuccess: async () => {
      setEmail("");
      await invalidate();
    },
  });
  const changeRole = useMutation({
    mutationFn: ({ userId, next }: { userId: string; next: TenantRole }) =>
      client.updateTenantMember(userId, next),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => client.removeTenantMember(userId),
    onSuccess: invalidate,
  });

  const members = membersQuery.data?.members ?? [];
  const roles: TenantRole[] = canGrantOwner ? ["member", "admin", "owner"] : ["member", "admin"];

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Members</CardTitle>
        <CardDescription>
          Removing a member revokes the API keys they created for this tenant.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) add.mutate();
          }}
        >
          <Input
            aria-label="Member email"
            className="max-w-xs"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="person@example.com"
            type="email"
            value={email}
          />
          <select
            aria-label="Role"
            className={selectClass}
            onChange={(event) => setRole(event.target.value as TenantRole)}
            value={role}
          >
            {roles.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <Button disabled={add.isPending || !email.trim()} type="submit">
            <PlusIcon data-icon="inline-start" />
            Add member
          </Button>
        </form>
        <ErrorLine error={add.error ?? changeRole.error ?? remove.error ?? membersQuery.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Keys</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.length === 0 ? (
              <EmptyRow columns={4}>No members.</EmptyRow>
            ) : (
              members.map((member) => (
                <TableRow key={member.userId}>
                  <TableCell>
                    <div className="font-medium">{member.name ?? member.email}</div>
                    {member.name ? (
                      <div className="text-xs text-muted-foreground">{member.email}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <select
                      aria-label={`Role for ${member.email}`}
                      className={selectClass}
                      disabled={changeRole.isPending || (member.role === "owner" && !canGrantOwner)}
                      onChange={(event) =>
                        changeRole.mutate({ userId: member.userId, next: event.target.value as TenantRole })
                      }
                      value={member.role}
                    >
                      {(member.role === "owner" && !canGrantOwner ? ["owner" as const] : roles).map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </TableCell>
                  <TableCell className="tabular-nums">{member.apiKeyCount}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      aria-label={`Remove ${member.email}`}
                      disabled={remove.isPending || member.userId === session.user.id}
                      onClick={() => {
                        if (window.confirm(`Remove ${member.email} and revoke their keys?`)) {
                          remove.mutate(member.userId);
                        }
                      }}
                      size="icon"
                      variant="ghost"
                    >
                      <Trash2Icon />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- invitations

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
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TenantRole>("member");
  const key = ["tenant", cacheKey, "invitations"];
  const invitationsQuery = useQuery({ queryKey: key, queryFn: () => client.tenantInvitations() });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: key });
  const canGrantOwner = session.platformAdmin || session.tenant?.role === "owner";
  // Invitations record who invited, so the API only accepts them from a signed-in account.
  const signedIn = session.method === "session";

  const invite = useMutation({
    mutationFn: () => client.inviteTenantMember({ email: email.trim(), role }),
    onSuccess: async () => {
      setEmail("");
      await invalidate();
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => client.cancelTenantInvitation(id),
    onSuccess: invalidate,
  });

  const invitations = invitationsQuery.data?.invitations ?? [];
  const roles: TenantRole[] = canGrantOwner ? ["member", "admin", "owner"] : ["member", "admin"];

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Invitations</CardTitle>
        <CardDescription>
          Invite people by email. They get a link to sign in or create an account and join.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {signedIn ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (email.trim()) invite.mutate();
            }}
          >
            <Input
              aria-label="Invite email"
              className="max-w-xs"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="person@example.com"
              type="email"
              value={email}
            />
            <select
              aria-label="Invited role"
              className={selectClass}
              onChange={(event) => setRole(event.target.value as TenantRole)}
              value={role}
            >
              {roles.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <Button disabled={invite.isPending || !email.trim()} type="submit">
              <MailIcon data-icon="inline-start" />
              {invite.isPending ? "Sending..." : "Send invite"}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">
            Invitations are sent from a signed-in account. Sign in with your email, Google or
            GitHub to invite people; API keys can only list them.
          </p>
        )}
        <ErrorLine error={invite.error ?? cancel.error ?? invitationsQuery.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invitations.length === 0 ? (
              <EmptyRow columns={4}>No pending invitations.</EmptyRow>
            ) : (
              invitations.map((invitation) => (
                <TableRow key={invitation.id}>
                  <TableCell className="font-medium">{invitation.email}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{invitation.role}</Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {new Date(invitation.expiresAt).toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      aria-label={`Cancel invitation for ${invitation.email}`}
                      disabled={!signedIn || cancel.isPending}
                      onClick={() => {
                        if (window.confirm(`Cancel the invitation for ${invitation.email}?`)) {
                          cancel.mutate(invitation.id);
                        }
                      }}
                      size="icon"
                      title={signedIn ? "Cancel invitation" : "Sign in with an account to cancel"}
                      variant="ghost"
                    >
                      <XIcon />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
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

type TenantTab = "sending" | "people";

/**
 * What a tenant still has to set up before it can send, worked out from the
 * same queries the cards below use (so nothing is fetched twice).
 */
function TenantSummary({
  client,
  session,
  cacheKey,
  onOpen,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
  onOpen: (tab: TenantTab) => void;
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

  const steps: Array<{ label: string; detail: string; done: boolean; tab: TenantTab }> = [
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
      tab: "sending",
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
      tab: "sending",
    },
    {
      label: "Invite your team",
      detail:
        members.length > 1
          ? `${members.length} members.`
          : "You are the only member. Invite people by email and pick their role.",
      done: members.length > 1,
      tab: "people",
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
      <CardContent>
        <ErrorLine error={tenantQuery.error} />
        <ol className="grid gap-2 md:grid-cols-3">
          {steps.map((step) => (
            <li key={step.label}>
              <button
                className="flex h-full w-full items-start gap-3 rounded-lg border border-line p-3 text-left transition-colors hover:border-signal/60 focus-visible:border-signal"
                onClick={() => onOpen(step.tab)}
                type="button"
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
                    {loading ? "Checking…" : step.detail}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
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
  const [tab, setTab] = useState<TenantTab>("sending");
  const tabs: Array<{ id: TenantTab; label: string }> = [
    { id: "sending", label: "Sending" },
    { id: "people", label: "People" },
  ];

  return (
    <div className="grid gap-4">
      <TenantSummary cacheKey={cacheKey} client={client} onOpen={setTab} session={session} />
      <div aria-label="Tenant sections" className="flex gap-1 border-b border-line" role="tablist">
        {tabs.map((item) => (
          <button
            aria-selected={tab === item.id}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === item.id
                ? "border-signal text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
            key={item.id}
            onClick={() => setTab(item.id)}
            role="tab"
            type="button"
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "sending" ? (
        <>
          <DomainsCard cacheKey={cacheKey} client={client} />
          <ProvidersCard cacheKey={cacheKey} client={client} />
        </>
      ) : (
        <>
          <MembersCard cacheKey={cacheKey} client={client} session={session} />
          <InvitationsCard cacheKey={cacheKey} client={client} session={session} />
        </>
      )}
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
}: {
  client: ApiClient;
  session: AuthSession;
  onSwitch: (tenant: string) => Promise<void>;
}) {
  const fixed = session.method === "api_key";
  const tenantsQuery = useQuery({
    queryKey: ["tenants", sessionCacheId(session), session.platformAdmin],
    queryFn: () => client.tenants(session.platformAdmin),
    enabled: !fixed,
  });
  const create = useMutation({
    mutationFn: (name: string) => client.createTenant({ name }),
    onSuccess: async (tenant) => {
      await tenantsQuery.refetch();
      await onSwitch(tenant.slug);
    },
  });

  if (fixed) {
    return session.tenant ? (
      <Badge className="hidden sm:inline-flex" variant="secondary">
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
    <select
      aria-label="Tenant"
      className={`${selectClass} max-w-[180px]`}
      disabled={create.isPending}
      onChange={(event) => {
        const value = event.target.value;
        if (value === "__new__") {
          const name = window.prompt("Name of the new tenant");
          if (name?.trim()) create.mutate(name.trim());
          event.target.value = current;
          return;
        }
        void onSwitch(value);
      }}
      title={errorText(create.error) ?? "Tenant"}
      value={current}
    >
      {session.tenant ? null : <option value="">No tenant</option>}
      {options.map((tenant) => (
        <option key={tenant.slug} value={tenant.slug}>
          {tenant.name}
        </option>
      ))}
      <option value="__new__">+ New tenant…</option>
    </select>
  );
}
