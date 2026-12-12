import { groupEmailEvents } from "@/lib/email-threads";
import { useState } from "react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightIcon, InfoIcon, SendIcon } from "lucide-react";

import { branding } from "@/branding";
import { FormField, FormRow, SectionCard } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ApiClient, AuthSession, DashboardScope, EmailEvent, TenantProviderTestResult } from "../api";
import { dashboardPagePath } from "../paths";
import { emailPollInterval } from "../realtime";
import { useRealtimeStatus } from "../use-realtime";
import { DomainsCard, ProvidersCard } from "./tenant-page";
import { ProviderTestResult, providerOptionLabel } from "./provider-test";

/** "Send through" value for normal routing through the queue. */
const AUTOMATIC = "auto";

/** Tenant admins/owners and platform admins manage domains and providers. */
function canManage(session: AuthSession) {
  return session.platformAdmin || session.tenant?.role === "owner" || session.tenant?.role === "admin";
}

/** First validation message of a TanStack Form field, or null. */
function firstError(errors: readonly unknown[]): string | null {
  const error = errors.find(Boolean);
  return error ? String(error) : null;
}

const linkClass = "text-foreground underline underline-offset-4 hover:text-signal";

// --------------------------------------------------------------- intro

function HowSendingWorks() {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line px-4 py-3 text-sm text-dim">
      <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-faint" />
      <p className="min-w-0">
        <span className="font-medium text-paper">How sending works: </span>
        your app calls <code className="font-mono text-[12.5px] text-paper">POST /api/emails</code>. The From address
        must be on a verified sender domain, and the email goes out through your own providers below or, when this
        tenant allows it, the platform's. Every send is listed on{" "}
        <a className={linkClass} href={dashboardPagePath("emails")}>
          Email events
        </a>
        .
      </p>
    </div>
  );
}

// ----------------------------------------------------------- test send

/**
 * Sends one real email. "Automatic" queues it through POST /api/emails, the
 * way an app sends. Picking a provider sends right away through only that
 * provider and shows its answer here.
 */
export function SendTestEmailCard({
  client,
  cacheKey = "",
  canPickProvider = false,
  onSent,
}: {
  client: ApiClient;
  cacheKey?: string;
  /** Tenant admins may pick one provider; the list needs that role. */
  canPickProvider?: boolean;
  onSent: () => Promise<void>;
}) {
  const [status, setStatus] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [testResult, setTestResult] = useState<TenantProviderTestResult | null>(null);
  const providersQuery = useQuery({
    queryKey: ["tenant", cacheKey, "providers"],
    queryFn: () => client.tenantProviders(),
    enabled: canPickProvider,
  });
  const providers = providersQuery.data?.providers ?? [];
  const form = useForm({
    defaultValues: {
      to: "",
      subject: `${branding.name} test email`,
      body: `Sent from the ${branding.name} dashboard.`,
      html: false,
      via: AUTOMATIC,
    },
    onSubmit: async ({ value }) => {
      setStatus(null);
      setTestResult(null);
      const content = value.html ? { html: value.body } : { text: value.body };
      if (value.via !== AUTOMATIC) {
        const result = await client.testTenantProvider(value.via, {
          to: value.to.trim(),
          subject: value.subject,
          ...content,
        });
        setTestResult(result);
        await onSent();
        return;
      }
      const result = await client.sendEmail({ to: value.to, subject: value.subject, ...content });
      setStatus({
        tone: "success",
        message: `Queued ${result.id}. It goes out through normal routing; see Recent emails for the result.`,
      });
      await onSent();
    },
  });

  return (
    <SectionCard
      description="Send a real email to check your domains and providers. Pick a provider to test only that one."
      title="Send a test email"
    >
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void form.handleSubmit().catch((err) => {
            setStatus({ tone: "error", message: err instanceof Error ? err.message : "Send failed" });
          });
        }}
      >
        <FormRow>
          <form.Field
            name="to"
            validators={{
              onChange: ({ value }) =>
                /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? undefined : "Use a valid recipient email.",
            }}
          >
            {(field) => (
              <FormField
                error={firstError(field.state.meta.errors)}
                htmlFor="send-email-to"
                label="Recipient"
                required
              >
                <Input
                  aria-invalid={field.state.meta.errors.length > 0}
                  id="send-email-to"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="name@example.com"
                  type="email"
                  value={field.state.value}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field
            name="subject"
            validators={{ onChange: ({ value }) => (value.trim() ? undefined : "Subject is required.") }}
          >
            {(field) => (
              <FormField
                error={firstError(field.state.meta.errors)}
                htmlFor="send-email-subject"
                label="Subject"
                required
              >
                <Input
                  aria-invalid={field.state.meta.errors.length > 0}
                  id="send-email-subject"
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  value={field.state.value}
                />
              </FormField>
            )}
          </form.Field>
        </FormRow>
        {canPickProvider ? (
          <form.Field name="via">
            {(field) => (
              <FormField
                hint={
                  field.state.value === AUTOMATIC
                    ? "Queued and routed like an email from your app: enabled providers in priority order."
                    : "Sent right away through this provider only, even when it is disabled. Uses its default sender."
                }
                label="Send through"
              >
                <Select
                  aria-label="Send through"
                  onValueChange={(value) => {
                    field.handleChange(value);
                    setStatus(null);
                    setTestResult(null);
                  }}
                  options={[
                    { value: AUTOMATIC, label: "Automatic (normal routing)" },
                    ...providers.map((provider) => ({ value: provider.id, label: providerOptionLabel(provider) })),
                  ]}
                  value={field.state.value}
                />
              </FormField>
            )}
          </form.Field>
        ) : null}
        <form.Field
          name="body"
          validators={{ onChange: ({ value }) => (value.trim() ? undefined : "Body is required.") }}
        >
          {(field) => (
            <FormField error={firstError(field.state.meta.errors)} htmlFor="send-email-body" label="Body" required>
              <Textarea
                aria-invalid={field.state.meta.errors.length > 0}
                id="send-email-body"
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                rows={5}
                value={field.state.value}
              />
            </FormField>
          )}
        </form.Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <form.Field name="html">
            {(field) => (
              <Field className="w-auto" orientation="horizontal">
                <Checkbox
                  aria-label="Send body as HTML"
                  checked={field.state.value}
                  onCheckedChange={(checked) => field.handleChange(checked === true)}
                />
                <FieldLabel>Send body as HTML</FieldLabel>
              </Field>
            )}
          </form.Field>
          <form.Subscribe
            selector={(state) =>
              [
                state.canSubmit,
                state.isSubmitting,
                state.values.to,
                state.values.subject,
                state.values.body,
                state.values.via,
              ] as const
            }
          >
            {([canSubmit, isSubmitting, to, subject, body, via]) => (
              <Button
                className="w-full sm:w-auto"
                disabled={!canSubmit || isSubmitting || !to.trim() || !subject.trim() || !body.trim()}
                loading={isSubmitting}
                type="submit"
              >
                {isSubmitting ? null : <SendIcon data-icon="inline-start" />}
                {isSubmitting ? (via === AUTOMATIC ? "Queueing..." : "Sending...") : "Send test email"}
              </Button>
            )}
          </form.Subscribe>
        </div>
        {status ? (
          <Alert variant={status.tone === "error" ? "destructive" : "default"}>
            <AlertDescription>{status.message}</AlertDescription>
          </Alert>
        ) : null}
        {testResult ? <ProviderTestResult result={testResult} /> : null}
      </form>
    </SectionCard>
  );
}

// -------------------------------------------------------- recent emails

const recentLimit = 5;
/** Events loaded for the recent list: each email has up to three (queued, processing, sent or failed). */
const recentEventLimit = 30;

function statusBadge(status: EmailEvent["status"]) {
  if (status === "failed") return <Badge variant="destructive">failed</Badge>;
  if (status === "sent") return <Badge variant="success">sent</Badge>;
  return <Badge variant="outline">{status}</Badge>;
}

function formatWhen(value: string) {
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(
    new Date(value),
  );
}

function RecentEmailsCard({
  client,
  cacheKey,
  scope,
}: {
  client: ApiClient;
  cacheKey: string;
  scope: DashboardScope;
}) {
  const realtimeStatus = useRealtimeStatus();
  const recentQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "email-events", scope, recentEventLimit],
    queryFn: () => client.emailEvents(scope, recentEventLimit),
    // Without a live stream, poll while an email is still on its way.
    refetchInterval: (query) => emailPollInterval(realtimeStatus, query.state.data?.emailEvents),
  });
  // One row per email with its latest status, like the Email events page.
  const emails = groupEmailEvents(recentQuery.data?.emailEvents ?? []).slice(0, recentLimit);

  return (
    <SectionCard
      action={
        <Button href={dashboardPagePath("emails")} size="sm" variant="outline">
          All email events
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      }
      description={scope === "all" ? "The last emails sent by this tenant." : "The last emails sent with your account."}
      title="Recent emails"
    >
      {recentQuery.error instanceof Error ? (
        <Alert variant="destructive">
          <AlertDescription>{recentQuery.error.message}</AlertDescription>
        </Alert>
      ) : null}
      {recentQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : emails.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No emails yet. Send a test email to check your setup; it shows up here.
        </p>
      ) : (
        <ul aria-label="Recent emails" className="grid gap-2">
          {emails.map(({ key, latest: event }) => (
            <li className="grid min-w-0 gap-1 rounded-lg border p-3" key={key}>
              <div className="flex min-w-0 items-center justify-between gap-3">
                <span className="truncate text-sm font-medium">{event.to}</span>
                {statusBadge(event.status)}
              </div>
              <div className="flex min-w-0 items-center justify-between gap-3 text-xs text-muted-foreground">
                <span className="truncate">{event.subject}</span>
                <span className="shrink-0 tabular-nums">{formatWhen(event.createdAt)}</span>
              </div>
              {event.error ? <p className="line-clamp-2 text-xs text-destructive">{event.error}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

// ----------------------------------------------------------------- page

/**
 * Everything about sending email in one place: a test send, the last few
 * emails, and (for tenant admins) the sender domains and providers.
 */
export function EmailPage({
  cacheKey,
  client,
  session,
  scope,
}: {
  cacheKey: string;
  client: ApiClient;
  session: AuthSession;
  scope: DashboardScope;
}) {
  const queryClient = useQueryClient();
  const manager = canManage(session);

  async function refreshEmails() {
    await queryClient.invalidateQueries({ queryKey: ["dashboard", cacheKey] });
  }

  return (
    <div className="grid min-w-0 gap-4">
      <HowSendingWorks />
      <div className="@container/email min-w-0">
        <div className="grid gap-4 @4xl/email:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] @4xl/email:items-start">
          <SendTestEmailCard
            cacheKey={cacheKey}
            canPickProvider={manager && Boolean(session.tenant)}
            client={client}
            onSent={refreshEmails}
          />
          <RecentEmailsCard cacheKey={cacheKey} client={client} scope={scope} />
        </div>
      </div>
      {!session.tenant ? (
        <Alert>
          <AlertDescription>
            Sender domains and providers belong to a tenant. Create or pick one from the tenant menu in the header.
          </AlertDescription>
        </Alert>
      ) : manager ? (
        <>
          <DomainsCard cacheKey={cacheKey} client={client} />
          <ProvidersCard cacheKey={cacheKey} client={client} userEmail={session.user.email} />
        </>
      ) : (
        <SectionCard
          description="Only tenant owners and admins can add sender domains and email providers. If a From address is refused, ask one of them to verify its domain."
          title="Sender domains and providers"
        />
      )}
    </div>
  );
}
