import React, { useEffect, useMemo, useRef, useState } from "react";
import { branding } from "@/branding";
import { BrandMark } from "@/components/brand";
import { useForm } from "@tanstack/react-form";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CheckIcon,
  Clock3Icon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailIcon,
  PowerIcon,
  RefreshCwIcon,
  RepeatIcon,
  SearchIcon,
  SendIcon,
  ShieldCheckIcon,
  UserPlusIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import {
  dashboardGroups,
  dashboardPageFromPath,
  dashboardPagePath,
  dashboardPages,
  type DashboardPage,
} from "./dashboard/routes";
import { TenantPage, TenantSwitcher } from "./dashboard/tenant-page";
import { AiPage } from "./dashboard/ai-page";
import { ServicesPage } from "./dashboard/services-page";
import { WorkflowsPage } from "./dashboard/workflows-page";
import { SignInSettings } from "./dashboard/signin-settings";
import { AccountSecurity } from "./dashboard/account-security";
import { loadSession, rememberTenant } from "./session";
import {
  api,
  sessionCacheId,
  ApiClient,
  type AppLog,
  type AuthSession,
  type DashboardAnalytics,
  type DashboardApiKey,
  type DashboardScope,
  type DashboardUser,
  type EmailEvent,
  type ProvidersConfigInput,
  type ProviderStatus,
  type RenewApiKeyResponse,
  type UsageEvent,
} from "./api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarNavLink,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
  useSidebarCollapsed,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  FormField,
  FormModal,
  FormRow,
  ResourceTable,
  SectionCard,
  useConfirm,
} from "@/components/kit";
import { cn } from "@/lib/utils";

const numberFormatter = new Intl.NumberFormat("en");
const percentFormatter = new Intl.NumberFormat("en", {
  maximumFractionDigits: 1,
  style: "percent",
});
const tablePageSize = 50;
const maxTableLimit = 200;

function formatDate(value: string | null) {
  if (!value) return "Never";
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatCount(value: number) {
  return numberFormatter.format(value);
}

function formatPercent(value: number) {
  return percentFormatter.format(value);
}

/** Tenant admins/owners and platform admins see tenant-wide data and admin pages. */
function canManage(session: AuthSession) {
  return (
    session.platformAdmin ||
    session.tenant?.role === "owner" ||
    session.tenant?.role === "admin"
  );
}

function statusVariant(
  value: "good" | "warn" | "neutral" | "bad",
): React.ComponentProps<typeof Badge>["variant"] {
  if (value === "bad") return "destructive";
  if (value === "neutral") return "secondary";
  return "outline";
}

const statusToneClass: Record<"good" | "warn" | "neutral" | "bad", string> = {
  good: "border-signal/40 text-signal",
  warn: "border-paper/30 text-paper",
  neutral: "text-dim",
  bad: "",
};

function StatusBadge({
  tone,
  children,
}: {
  tone: "good" | "warn" | "neutral" | "bad";
  children: React.ReactNode;
}) {
  return (
    <Badge
      className={cn("shrink-0", statusToneClass[tone])}
      variant={statusVariant(tone)}
    >
      {children}
    </Badge>
  );
}

function BrandLogo() {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center">
      <BrandMark size={22} />
    </span>
  );
}

function TableFrame({ children, className }: React.ComponentProps<"div">) {
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-lg border", className)}>
      {children}
    </div>
  );
}

function EmptyTableRow({
  colSpan,
  children,
}: {
  colSpan: number;
  children: React.ReactNode;
}) {
  return (
    <TableRow>
      <TableCell className="text-muted-foreground" colSpan={colSpan}>
        {children}
      </TableCell>
    </TableRow>
  );
}

function DetailDialogContent({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <DialogContent size="lg">
      {children}
    </DialogContent>
  );
}

function emailStatusTone(
  status: EmailEvent["status"],
): "good" | "warn" | "neutral" | "bad" {
  if (status === "failed") return "bad";
  if (status === "processing") return "warn";
  if (status === "queued") return "neutral";
  return "good";
}

function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  hint: string;
  icon: LucideIcon;
}) {
  return (
    <Card className="shadow-none">
      <CardHeader className="grid-cols-[1fr_auto]">
        <div className="min-w-0">
          <CardDescription className="text-[12px] font-medium text-dim">
            {label}
          </CardDescription>
          <CardTitle className="mt-3 text-3xl font-medium tabular-nums tracking-tight group-data-[size=sm]/card:text-3xl">
            {value}
          </CardTitle>
        </div>
        <Icon aria-hidden="true" className="size-4 text-faint" />
      </CardHeader>
      <CardContent>
        <p className="text-sm text-dim">{hint}</p>
      </CardContent>
    </Card>
  );
}

function BucketList({
  title,
  items,
}: {
  title: string;
  items: Array<{ name: string; count: number }>;
}) {
  const max = Math.max(...items.map((item) => item.count), 1);

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {items.map((item) => (
          <div className="grid gap-2" key={item.name}>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate font-medium">{item.name}</span>
              <span className="tabular-nums text-muted-foreground">
                {formatCount(item.count)}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden bg-line">
              <div
                className="h-full bg-signal"
                style={{ width: `${Math.max(6, (item.count / max) * 100)}%` }}
              />
            </div>
          </div>
        ))}
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No records in this range.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function TopRoutesCard({
  routes,
}: {
  routes: DashboardAnalytics["topRoutes"];
}) {
  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle>Top routes</CardTitle>
        <CardDescription>
          Highest traffic protected routes in the last 24 hours
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <TableFrame className="hidden @3xl/page:block">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[55%]">Route</TableHead>
                <TableHead className="w-[15%]">Requests</TableHead>
                <TableHead className="w-[15%]">Errors</TableHead>
                <TableHead className="w-[15%]">Avg duration</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {routes.map((route) => (
                <TableRow key={`${route.method}:${route.path}`}>
                  <TableCell className="min-w-0">
                    <div className="min-w-0">
                      <p className="font-medium">{route.method}</p>
                      <p className="truncate text-sm text-muted-foreground">
                        {route.path}
                      </p>
                    </div>
                  </TableCell>
                  <TableCell>{formatCount(route.requests)}</TableCell>
                  <TableCell>{formatCount(route.errors)}</TableCell>
                  <TableCell>{formatCount(route.averageDurationMs)}ms</TableCell>
                </TableRow>
              ))}
              {routes.length === 0 ? (
                <EmptyTableRow colSpan={4}>
                  No route activity in this range.
                </EmptyTableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
        <div className="grid gap-2 @3xl/page:hidden">
          {routes.map((route) => (
            <div
              className="grid gap-2 rounded-lg border bg-background p-3"
              key={`${route.method}:${route.path}`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">{route.method}</span>
                <span className="text-sm text-muted-foreground">
                  {formatCount(route.requests)} requests
                </span>
              </div>
              <p className="truncate text-sm text-muted-foreground">
                {route.path}
              </p>
              <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>{formatCount(route.errors)} errors</span>
                <span>{formatCount(route.averageDurationMs)}ms avg</span>
              </div>
            </div>
          ))}
          {routes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No route activity in this range.
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function AnalyticsPanel({ analytics }: { analytics: DashboardAnalytics }) {
  return (
    <div className="grid gap-4">
      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard
          label="24h requests"
          value={formatCount(analytics.totals.requests)}
          hint={`${formatCount(analytics.totals.errors)} errors recorded`}
          icon={ActivityIcon}
        />
        <MetricCard
          label="Failure rate"
          value={formatPercent(analytics.totals.failureRate)}
          hint="HTTP 4xx/5xx over total requests"
          icon={AlertTriangleIcon}
        />
        <MetricCard
          label="Average latency"
          value={`${formatCount(analytics.totals.averageDurationMs)}ms`}
          hint="Mean protected route duration"
          icon={Clock3Icon}
        />
        <MetricCard
          label="Active users"
          value={formatCount(analytics.totals.activeUsers)}
          hint="Distinct users with API traffic"
          icon={UsersIcon}
        />
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <BucketList
          title="Requests by status"
          items={analytics.requestsByStatus}
        />
        <BucketList title="Emails by status" items={analytics.emailsByStatus} />
        <BucketList
          title="Emails by provider"
          items={analytics.emailsByProvider}
        />
      </section>

      <TopRoutesCard routes={analytics.topRoutes} />
    </div>
  );
}

function ScopeSwitch({
  scope,
  disabled,
  onChange,
}: {
  scope: DashboardScope;
  disabled: boolean;
  onChange: (scope: DashboardScope) => void;
}) {
  return (
    <ToggleGroup
      aria-label="Dashboard data scope"
      onValueChange={(value) => {
        if (value === "mine" || value === "all") onChange(value);
      }}
      value={scope}
    >
      <ToggleGroupItem value="mine">Mine</ToggleGroupItem>
      <ToggleGroupItem disabled={disabled} value="all">
        All
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function ProviderRail({
  providers,
  manager,
  pending,
  onUpdate,
}: {
  providers: ProviderStatus[];
  manager: boolean;
  pending: boolean;
  onUpdate: (config: ProvidersConfigInput) => void;
}) {
  const confirm = useConfirm();
  // Render in routing order; disabled providers sort last.
  const ordered = [...providers].sort((a, b) => a.order - b.order);
  const enabledNames = ordered
    .filter((provider) => provider.role !== "disabled")
    .map((provider) => provider.name);

  async function toggle(provider: ProviderStatus) {
    const enable = provider.role === "disabled";
    if (!enable) {
      const confirmed = await confirm({
        title: `Disable ${provider.name}?`,
        description:
          "Nothing is routed to this provider until it is enabled again. The remaining providers keep their order.",
        confirmLabel: "Disable provider",
        destructive: true,
      });
      if (!confirmed) return;
    }
    onUpdate({ enabled: { [provider.name]: enable } });
  }

  function move(provider: ProviderStatus, direction: -1 | 1) {
    const index = enabledNames.indexOf(provider.name);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= enabledNames.length) return;
    const next = [...enabledNames];
    [next[index], next[target]] = [next[target], next[index]];
    onUpdate({ order: next });
  }

  return (
    <SectionCard
      description={
        manager
          ? "Enable providers and set the routing order"
          : "Routing order and readiness"
      }
      title="Providers"
    >
      {ordered.length === 0 ? (
        <p className="text-sm text-muted-foreground">No providers configured.</p>
      ) : (
        <ul className="grid gap-2">
          {ordered.map((provider) => {
            const isEnabled = provider.role !== "disabled";
            const enabledIndex = enabledNames.indexOf(provider.name);
            return (
              <li
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border p-3"
                key={provider.name}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="truncate font-medium uppercase">{provider.name}</p>
                    <StatusBadge
                      tone={
                        !isEnabled
                          ? "neutral"
                          : provider.configured
                            ? "good"
                            : "warn"
                      }
                    >
                      {provider.role}
                    </StatusBadge>
                  </div>
                  <p className="truncate text-sm text-muted-foreground">
                    {provider.host ?? provider.endpoint ?? "Not configured"}
                  </p>
                </div>
                {manager ? (
                  <div className="flex shrink-0 items-center gap-1">
                    {isEnabled ? (
                      <>
                        <Button
                          aria-label={`Move ${provider.name} up`}
                          disabled={pending || enabledIndex <= 0}
                          onClick={() => move(provider, -1)}
                          size="icon-sm"
                          variant="outline"
                        >
                          <ChevronUpIcon />
                        </Button>
                        <Button
                          aria-label={`Move ${provider.name} down`}
                          disabled={
                            pending || enabledIndex >= enabledNames.length - 1
                          }
                          onClick={() => move(provider, 1)}
                          size="icon-sm"
                          variant="outline"
                        >
                          <ChevronDownIcon />
                        </Button>
                      </>
                    ) : null}
                    <Button
                      aria-label={`${isEnabled ? "Disable" : "Enable"} ${provider.name}`}
                      className="min-w-[5.5rem]"
                      disabled={pending}
                      onClick={() => void toggle(provider)}
                      size="sm"
                      variant="outline"
                    >
                      <PowerIcon data-icon="inline-start" />
                      {isEnabled ? "Disable" : "Enable"}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

/** First validation message of a TanStack Form field, or null. */
function firstError(errors: readonly unknown[]): string | null {
  const error = errors.find(Boolean);
  return error ? String(error) : null;
}

/**
 * Shows a secret that the API returns only once (a new or renewed API key),
 * with a copy button. Keeps the last value while the modal animates closed.
 */
function OneTimeKeyDialog({
  title,
  secret,
  onClose,
}: {
  title: string;
  secret: { token: string; description: string } | null;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(secret);
  if (secret && secret.token !== shown?.token) setShown(secret);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={Boolean(secret)}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{shown?.description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Alert>
            <KeyRoundIcon />
            <AlertDescription>
              This is the only time the full key is shown. Copy it now and
              store it somewhere safe.
            </AlertDescription>
          </Alert>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-xs break-all select-all">
              {shown?.token}
            </code>
            <CopyButton
              className="shrink-0"
              label="Copy API key"
              size="sm"
              value={shown?.token ?? ""}
              variant="outline"
            >
              <CopyIcon data-icon="inline-start" />
              Copy key
            </CopyButton>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const registerScopeOptions = [
  {
    name: "sendScope",
    label: "Email sending",
    description: "Allow POST /api/emails.",
  },
  {
    name: "taskScope",
    label: "Task enqueue",
    description: "Allow scheduled task creation.",
  },
  {
    name: "aiScope",
    label: "AI gateway",
    description: "Allow POST /api/ai/chat (uses the tenant AI budget).",
  },
  {
    name: "workflowScope",
    label: "Workflow runs",
    description: "Allow starting and reading workflow runs.",
  },
  {
    name: "servicesScope",
    label: "Service gateway",
    description: "Allow calls to outside APIs through /api/services.",
  },
] as const;

function RegisterUserPanel({
  client,
  disabled,
  onRegistered,
}: {
  client: ApiClient;
  disabled: boolean;
  onRegistered: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{
    token: string;
    description: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      email: "",
      name: "",
      sendScope: true,
      taskScope: false,
      aiScope: false,
      workflowScope: false,
      servicesScope: false,
    },
    onSubmit: async ({ value, formApi }) => {
      setResult(null);
      setError(null);
      const scopes = ["user"];
      if (value.sendScope) scopes.push("emails:send");
      if (value.taskScope) scopes.push("tasks:enqueue");
      if (value.aiScope) scopes.push("ai:invoke");
      if (value.workflowScope) scopes.push("workflows:run");
      if (value.servicesScope) scopes.push("services:invoke");
      const response = await client.registerUser({
        email: value.email.trim(),
        name: value.name.trim() || undefined,
        scopes,
      });
      setResult({
        token: response.apiKey.token.trim(),
        description: `Created ${response.user.email} with a new API key.`,
      });
      formApi.reset();
      setOpen(false);
      await onRegistered();
    },
  });

  function openForm() {
    form.reset();
    setError(null);
    setOpen(true);
  }

  function submit() {
    setError(null);
    void form.handleSubmit().catch((err) => {
      setError(err instanceof Error ? err.message : "Registration failed");
    });
  }

  return (
    <>
      <SectionCard
        action={
          <Button disabled={disabled} onClick={openForm}>
            <UserPlusIcon data-icon="inline-start" />
            Register user
          </Button>
        }
        description="Create a user and issue their first API key. The key is shown once."
        title="Register user"
      />
      <form.Subscribe
        selector={(state) =>
          [state.canSubmit, state.isSubmitting, state.values.email] as const
        }
      >
        {([canSubmit, isSubmitting, email]) => (
          <FormModal
            canSubmit={!disabled && canSubmit && email.trim().length > 0}
            description="The user gets the scopes you choose. Their API key is shown once after creation."
            error={error}
            onOpenChange={setOpen}
            onSubmit={submit}
            open={open}
            pending={isSubmitting}
            pendingLabel="Creating..."
            submitLabel="Create user and key"
            title="Register user"
          >
            <FormRow>
              <form.Field
                name="email"
                validators={{
                  onChange: ({ value }) =>
                    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
                      ? undefined
                      : "Use a valid email address.",
                }}
              >
                {(field) => (
                  <FormField
                    error={firstError(field.state.meta.errors)}
                    htmlFor="register-email"
                    label="Email"
                    required
                  >
                    <Input
                      aria-invalid={field.state.meta.errors.length > 0}
                      disabled={disabled}
                      id="register-email"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      placeholder="name@example.com"
                      type="email"
                      value={field.state.value}
                    />
                  </FormField>
                )}
              </form.Field>
              <form.Field name="name">
                {(field) => (
                  <FormField htmlFor="register-name" label="Name">
                    <Input
                      disabled={disabled}
                      id="register-name"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      placeholder="Optional"
                      value={field.state.value}
                    />
                  </FormField>
                )}
              </form.Field>
            </FormRow>
            <FieldSet>
              <FieldLegend variant="label">Scopes</FieldLegend>
              <div className="grid gap-3 sm:grid-cols-2">
                {registerScopeOptions.map((option) => (
                  <form.Field key={option.name} name={option.name}>
                    {(field) => (
                      <Field
                        className="rounded-lg border p-3"
                        orientation="horizontal"
                      >
                        <Checkbox
                          aria-label={option.label}
                          checked={field.state.value}
                          disabled={disabled}
                          onCheckedChange={(checked) =>
                            field.handleChange(checked === true)
                          }
                        />
                        <div className="min-w-0">
                          <FieldLabel>{option.label}</FieldLabel>
                          <FieldDescription>{option.description}</FieldDescription>
                        </div>
                      </Field>
                    )}
                  </form.Field>
                ))}
              </div>
            </FieldSet>
          </FormModal>
        )}
      </form.Subscribe>
      <OneTimeKeyDialog
        onClose={() => setResult(null)}
        secret={result}
        title="User registered"
      />
    </>
  );
}

function SendEmailPanel({
  client,
  onSent,
}: {
  client: ApiClient;
  onSent: () => Promise<void>;
}) {
  const [status, setStatus] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const form = useForm({
    defaultValues: {
      to: "",
      subject: `${branding.name} test email`,
      body: `Sent from the ${branding.name} dashboard.`,
      html: false,
    },
    onSubmit: async ({ value }) => {
      setStatus(null);
      const result = await client.sendEmail({
        to: value.to,
        subject: value.subject,
        ...(value.html ? { html: value.body } : { text: value.body }),
      });
      setStatus({ tone: "success", message: `Queued ${result.id}` });
      await onSent();
    },
  });

  return (
    <SectionCard
      description="Queue a message through the Resend-compatible POST /api/emails"
      title="Send test email"
    >
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void form.handleSubmit().catch((err) => {
            setStatus({
              tone: "error",
              message: err instanceof Error ? err.message : "Send failed",
            });
          });
        }}
      >
        <FormRow>
          <form.Field
            name="to"
            validators={{
              onChange: ({ value }) =>
                /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
                  ? undefined
                  : "Use a valid recipient email.",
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
            validators={{
              onChange: ({ value }) =>
                value.trim() ? undefined : "Subject is required.",
            }}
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
        <form.Field
          name="body"
          validators={{
            onChange: ({ value }) =>
              value.trim() ? undefined : "Body is required.",
          }}
        >
          {(field) => (
            <FormField
              error={firstError(field.state.meta.errors)}
              htmlFor="send-email-body"
              label="Body"
              required
            >
              <Textarea
                aria-invalid={field.state.meta.errors.length > 0}
                id="send-email-body"
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                rows={6}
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
                  onCheckedChange={(checked) =>
                    field.handleChange(checked === true)
                  }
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
              ] as const
            }
          >
            {([canSubmit, isSubmitting, to, subject, body]) => (
              <Button
                className="w-full sm:w-auto"
                disabled={
                  !canSubmit ||
                  isSubmitting ||
                  !to.trim() ||
                  !subject.trim() ||
                  !body.trim()
                }
                loading={isSubmitting}
                type="submit"
              >
                {isSubmitting ? null : <SendIcon data-icon="inline-start" />}
                {isSubmitting ? "Queueing..." : "Send test"}
              </Button>
            )}
          </form.Subscribe>
        </div>
        {status ? (
          <Alert variant={status.tone === "error" ? "destructive" : "default"}>
            <AlertDescription>{status.message}</AlertDescription>
          </Alert>
        ) : null}
      </form>
    </SectionCard>
  );
}

/** Search on the left, filters on the right; wraps onto two lines on phones. */
function TableToolbar({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
  );
}

function UsersTable({ users }: { users: DashboardUser[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | DashboardUser["status"]>("all");
  const filtered = users.filter(
    (user) =>
      (filter === "all" || user.status === filter) &&
      matchesSearch([user.email, user.name, user.role, user.tenantRole], query),
  );

  return (
    <SectionCard
      description={`${filtered.length} of ${users.length} accounts, with keys and recorded activity`}
      title="Users"
    >
      <TableToolbar>
        <TableSearch
          onChange={setQuery}
          placeholder="Search email, name, or role"
          value={query}
        />
        <ToggleGroup
          aria-label="User status filter"
          className="max-w-full overflow-x-auto"
          onValueChange={(value) => {
            if (value) setFilter(value as typeof filter);
          }}
          value={filter}
        >
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="active">Active</ToggleGroupItem>
          <ToggleGroupItem value="disabled">Disabled</ToggleGroupItem>
        </ToggleGroup>
      </TableToolbar>
      <ResourceTable
        aria-label="Users"
        columns={[
          {
            id: "role",
            header: "Role",
            className: "w-[16%]",
            cell: (user) => (
              <StatusBadge tone={user.status === "active" ? "good" : "bad"}>
                {user.role}
              </StatusBadge>
            ),
          },
          {
            id: "keys",
            header: "Keys",
            className: "w-[10%]",
            cell: (user) => formatCount(user.apiKeyCount),
          },
          {
            id: "requests",
            header: "Requests",
            className: "w-[13%]",
            cell: (user) => formatCount(user.requestCount),
          },
          {
            id: "emails",
            header: "Emails",
            className: "w-[11%]",
            cell: (user) => formatCount(user.emailCount),
          },
          {
            id: "last-seen",
            header: "Last seen",
            className: "w-[16%]",
            cell: (user) => formatDate(user.lastSeenAt),
          },
        ]}
        empty={{
          title: users.length === 0 ? "No users yet" : "No users match",
          description:
            users.length === 0
              ? "Registered users appear here."
              : "Try a different search or status.",
        }}
        primary={{
          id: "user",
          header: "User",
          className: "w-[34%]",
          cell: (user) => (
            <div className="min-w-0">
              <p className="truncate">{user.email}</p>
              <p className="truncate text-sm font-normal text-muted-foreground">
                {user.name ?? "Unnamed"}
              </p>
            </div>
          ),
        }}
        rowKey={(user) => user.id}
        rows={filtered}
      />
    </SectionCard>
  );
}

function CopyButton({
  value,
  label = "Copy",
  children,
  className,
  size = "icon-sm",
  variant = "ghost",
}: {
  value: string;
  label?: string;
  children?: React.ReactNode;
  className?: string;
  size?: React.ComponentProps<typeof Button>["size"];
  variant?: React.ComponentProps<typeof Button>["variant"];
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  return (
    <Button
      aria-label={label}
      disabled={!value}
      className={className}
      onClick={() => void copy()}
      size={size}
      variant={variant}
    >
      {children ? (
        copied ? (
          <>
            <CheckIcon data-icon="inline-start" />
            Copied
          </>
        ) : (
          children
        )
      ) : copied ? (
        <CheckIcon />
      ) : (
        <CopyIcon />
      )}
    </Button>
  );
}

function ApiKeysTable({
  apiKeys,
  renewedKey,
  pendingKeyActionId,
  onRevoke,
  onRenew,
  onDismissRenewed,
}: {
  apiKeys: DashboardApiKey[];
  renewedKey: RenewApiKeyResponse | null;
  pendingKeyActionId?: string;
  onRevoke: (apiKey: DashboardApiKey) => void;
  onRenew: (apiKey: DashboardApiKey) => void;
  onDismissRenewed: () => void;
}) {
  const confirm = useConfirm();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "revoked" | "expired">(
    "all",
  );
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const now = Date.now();
  const filtered = apiKeys.filter((apiKey) => {
    const expired = Boolean(apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() < now);
    const revoked = Boolean(apiKey.revokedAt);
    const active = !expired && !revoked;
    const matchesFilter =
      filter === "all" ||
      (filter === "active" && active) ||
      (filter === "revoked" && revoked) ||
      (filter === "expired" && expired);
    return matchesFilter && matchesSearch([
      apiKey.id,
      apiKey.name,
      apiKey.keyPrefix,
      apiKey.userEmail,
      apiKey.userName,
      apiKey.userRole,
      apiKey.scopes.join(" "),
    ], query);
  });

  function keyTone(apiKey: DashboardApiKey): "good" | "warn" | "neutral" | "bad" {
    if (apiKey.revokedAt) return "bad";
    if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() < now) return "warn";
    return "good";
  }

  function keyStatus(apiKey: DashboardApiKey) {
    if (apiKey.revokedAt) return "revoked";
    if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() < now) return "expired";
    return "active";
  }

  function displayPrefix(apiKey: DashboardApiKey) {
    if (visible[apiKey.id]) return apiKey.keyPrefix;
    return `${apiKey.keyPrefix.slice(0, 4)}****${apiKey.keyPrefix.slice(-2)}`;
  }

  function exportLine(apiKey: DashboardApiKey) {
    return [
      `owner=${apiKey.userEmail}`,
      `name=${apiKey.name}`,
      `status=${keyStatus(apiKey)}`,
      `prefix=${apiKey.keyPrefix}`,
      `id=${apiKey.id}`,
      `scopes=${apiKey.scopes.join("|")}`,
      `lastUsed=${apiKey.lastUsedAt ?? "never"}`,
    ].join("\t");
  }

  async function renew(apiKey: DashboardApiKey) {
    const confirmed = await confirm({
      title: `Renew ${apiKey.name}?`,
      description:
        "A new secret is issued and the current key is revoked. Anything still using the old key stops working.",
      confirmLabel: "Renew key",
      destructive: false,
    });
    if (confirmed) onRenew(apiKey);
  }

  async function revoke(apiKey: DashboardApiKey) {
    const confirmed = await confirm({
      title: `Revoke ${apiKey.name}?`,
      description: `Requests made with this key for ${apiKey.userEmail} will be rejected. This cannot be undone.`,
      confirmLabel: "Revoke key",
      destructive: true,
    });
    if (confirmed) onRevoke(apiKey);
  }

  const visibleExport = filtered.map(exportLine).join("\n");

  return (
    <SectionCard
      action={
        <CopyButton
          value={visibleExport}
          label="Copy visible API keys"
          size="sm"
          variant="outline"
        >
          <CopyIcon data-icon="inline-start" />
          Copy visible
        </CopyButton>
      }
      description="Key inventory for review. Full secrets are only shown once, at creation or renewal."
      title="API keys"
    >
      <TableToolbar>
        <TableSearch
          value={query}
          onChange={setQuery}
          placeholder="Search owner, key name, prefix, ID, or scope"
        />
        <ToggleGroup
          aria-label="API key filter"
          className="max-w-full overflow-x-auto"
          onValueChange={(value) => {
            if (value) setFilter(value as typeof filter);
          }}
          value={filter}
        >
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="active">Active</ToggleGroupItem>
          <ToggleGroupItem value="revoked">Revoked</ToggleGroupItem>
          <ToggleGroupItem value="expired">Expired</ToggleGroupItem>
        </ToggleGroup>
      </TableToolbar>
      <ResourceTable
        actions={(apiKey) => {
          const locked =
            Boolean(apiKey.revokedAt) || pendingKeyActionId === apiKey.id;
          return [
            {
              label: "Renew",
              icon: <RefreshCwIcon />,
              disabled: locked,
              onSelect: () => void renew(apiKey),
            },
            {
              label: "Copy ID",
              icon: <CopyIcon />,
              onSelect: () => void navigator.clipboard.writeText(apiKey.id),
            },
            {
              label: "Copy details",
              icon: <CopyIcon />,
              onSelect: () =>
                void navigator.clipboard.writeText(exportLine(apiKey)),
            },
            {
              label: "Revoke",
              icon: <PowerIcon />,
              destructive: true,
              disabled: locked,
              onSelect: () => void revoke(apiKey),
            },
          ];
        }}
        aria-label="API keys"
        columns={[
          {
            id: "owner",
            header: "Owner",
            className: "w-[26%]",
            cell: (apiKey) => (
              <div className="min-w-0">
                <p className="truncate">{apiKey.userEmail}</p>
                <p className="truncate text-sm text-muted-foreground">
                  {apiKey.userName ?? apiKey.userRole}
                </p>
              </div>
            ),
          },
          {
            id: "status",
            header: "Status",
            className: "w-[12%]",
            cell: (apiKey) => (
              <StatusBadge tone={keyTone(apiKey)}>{keyStatus(apiKey)}</StatusBadge>
            ),
          },
          {
            id: "scopes",
            header: "Scopes",
            className: "w-[18%]",
            cell: (apiKey) => (
              <span className="text-muted-foreground">
                {apiKey.scopes.join(", ")}
              </span>
            ),
          },
          {
            id: "last-used",
            header: "Last used",
            className: "w-[14%]",
            cell: (apiKey) => formatDate(apiKey.lastUsedAt),
          },
        ]}
        empty={{
          title: apiKeys.length === 0 ? "No API keys yet" : "No API keys match",
          description:
            apiKeys.length === 0
              ? "Keys appear here once users are registered."
              : "Try a different search or status.",
        }}
        primary={{
          id: "key",
          header: "Key",
          className: "w-[30%]",
          cell: (apiKey) => (
            <div className="min-w-0">
              <p className="truncate">{apiKey.name}</p>
              <div className="flex min-w-0 items-center gap-1 font-normal">
                <code className="truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">
                  {displayPrefix(apiKey)}
                </code>
                <Button
                  aria-label={visible[apiKey.id] ? "Hide key prefix" : "Show key prefix"}
                  onClick={() =>
                    setVisible((current) => ({
                      ...current,
                      [apiKey.id]: !current[apiKey.id],
                    }))
                  }
                  size="icon-sm"
                  variant="ghost"
                >
                  {visible[apiKey.id] ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </div>
            </div>
          ),
        }}
        rowKey={(apiKey) => apiKey.id}
        rowLabel={(apiKey) => apiKey.name ?? apiKey.id}
        rows={filtered}
      />
      <OneTimeKeyDialog
        onClose={onDismissRenewed}
        secret={
          renewedKey
            ? {
                token: renewedKey.token.trim(),
                description: `New secret for ${renewedKey.name}. The previous key has been revoked.`,
              }
            : null
        }
        title="API key renewed"
      />
    </SectionCard>
  );
}

function matchesSearch(
  values: Array<string | number | null | undefined>,
  query: string,
) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return values.some((value) =>
    String(value ?? "")
      .toLowerCase()
      .includes(needle),
  );
}

function logTone(level: AppLog["level"]): "good" | "warn" | "neutral" | "bad" {
  if (level === "error") return "bad";
  if (level === "warn") return "warn";
  if (level === "info") return "good";
  return "neutral";
}

function DetailField({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  const displayValue =
    value === null || value === undefined || value === "" ? "None" : value;
  return (
    <div className="grid gap-1 rounded-lg border bg-background p-3">
      <span className="text-[12px] font-medium text-dim">
        {label}
      </span>
      <span
        className={mono ? "break-all font-mono text-xs" : "break-words text-sm"}
      >
        {displayValue}
      </span>
    </div>
  );
}

function MetadataBlock({ value }: { value: Record<string, unknown> }) {
  const content = Object.keys(value).length
    ? JSON.stringify(value, null, 2)
    : "No metadata recorded.";
  return (
    <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed">
      {content}
    </pre>
  );
}

function TableSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="min-w-[min(100%,16rem)] flex-1">
      <Input
        aria-label={placeholder}
        leftElement={<SearchIcon aria-hidden="true" />}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="search"
        value={value}
      />
    </div>
  );
}

function useLoadMoreSentinel(canLoadMore: boolean, onLoadMore: () => void) {
  const markerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker || !canLoadMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { rootMargin: "240px" },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [canLoadMore, onLoadMore]);

  return markerRef;
}

function LoadMoreMarker({
  canLoadMore,
  onLoadMore,
}: {
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const markerRef = useLoadMoreSentinel(canLoadMore, onLoadMore);
  return (
    <div className="flex justify-center pt-2" ref={markerRef}>
      {canLoadMore ? (
        <Button size="sm" variant="outline" onClick={onLoadMore}>
          Load more
        </Button>
      ) : null}
    </div>
  );
}

/** The last non-null value, so a closing modal keeps its content while it animates out. */
function useRetained<T>(value: T | null): T | null {
  const [retained, setRetained] = useState(value);
  if (value !== null && value !== retained) setRetained(value);
  return value ?? retained;
}

function UsageDetailDialog({
  event: current,
  onClose,
}: {
  event: UsageEvent | null;
  onClose: () => void;
}) {
  const event = useRetained(current);
  return (
    <Dialog open={Boolean(current)} onOpenChange={(open) => !open && onClose()}>
      <DetailDialogContent>
        {event ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {event.method} {event.path}
              </DialogTitle>
              <DialogDescription>
                Request details, API key context, and error metadata.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="grid gap-3 sm:grid-cols-2">
                <DetailField label="Status" value={event.statusCode} />
                <DetailField label="Duration" value={`${event.durationMs}ms`} />
                <DetailField
                  label="Auth method"
                  value={event.authMethod ?? "unknown"}
                />
                <DetailField
                  label="Created"
                  value={formatDate(event.createdAt)}
                />
                <DetailField label="Request ID" mono value={event.requestId} />
                <DetailField
                  label="API key ID"
                  mono
                  value={event.apiKeyId ?? "None"}
                />
                <DetailField
                  label="User ID"
                  mono
                  value={event.userId ?? "None"}
                />
                <DetailField
                  label="Error code"
                  mono
                  value={event.errorCode ?? "None"}
                />
                <DetailField label="IP" mono value={event.ip ?? "None"} />
                <DetailField
                  label="User agent"
                  value={event.userAgent ?? "None"}
                />
              </div>
            </DialogBody>
            <DialogFooter showCloseButton />
          </>
        ) : null}
      </DetailDialogContent>
    </Dialog>
  );
}

function EmailDetailDialog({
  event: current,
  onClose,
}: {
  event: EmailEvent | null;
  onClose: () => void;
}) {
  const event = useRetained(current);
  return (
    <Dialog open={Boolean(current)} onOpenChange={(open) => !open && onClose()}>
      <DetailDialogContent>
        {event ? (
          <>
            <DialogHeader>
              <DialogTitle>{event.subject}</DialogTitle>
              <DialogDescription>
                Email event details, provider state, and resend context.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="grid gap-3 sm:grid-cols-2">
                <DetailField label="Recipient" value={event.to} />
                <DetailField label="Status" value={event.status} />
                <DetailField
                  label="Provider"
                  value={event.provider ?? "pending"}
                />
                <DetailField
                  label="Created"
                  value={formatDate(event.createdAt)}
                />
                <DetailField
                  label="Request ID"
                  mono
                  value={event.requestId ?? "None"}
                />
                <DetailField label="Job ID" mono value={event.jobId ?? "None"} />
                <DetailField
                  label="API key ID"
                  mono
                  value={event.apiKeyId ?? "None"}
                />
                <DetailField
                  label="User ID"
                  mono
                  value={event.userId ?? "None"}
                />
                <DetailField
                  label="Message ID"
                  mono
                  value={event.messageId ?? "None"}
                />
                <DetailField label="Error" value={event.error ?? "None"} />
              </div>
              <div className="grid gap-2">
                <span className="text-[12px] font-medium text-dim">
                  Metadata
                </span>
                <MetadataBlock value={event.metadata} />
              </div>
            </DialogBody>
            <DialogFooter showCloseButton />
          </>
        ) : null}
      </DetailDialogContent>
    </Dialog>
  );
}

function LogDetailDialog({
  log: current,
  onClose,
}: {
  log: AppLog | null;
  onClose: () => void;
}) {
  const log = useRetained(current);
  return (
    <Dialog open={Boolean(current)} onOpenChange={(open) => !open && onClose()}>
      <DetailDialogContent>
        {log ? (
          <>
            <DialogHeader>
              <DialogTitle>{log.message}</DialogTitle>
              <DialogDescription>
                Log details, request context, and the linked API key or user
                where available.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="grid gap-3 sm:grid-cols-2">
                <DetailField label="Level" value={log.level} />
                <DetailField label="Created" value={formatDate(log.createdAt)} />
                <DetailField label="Path" value={log.path ?? "None"} />
                <DetailField
                  label="Request ID"
                  mono
                  value={log.requestId ?? "None"}
                />
                <DetailField label="User ID" mono value={log.userId ?? "None"} />
              </div>
              <div className="grid gap-2">
                <span className="text-[12px] font-medium text-dim">
                  Metadata
                </span>
                <MetadataBlock value={log.metadata} />
              </div>
            </DialogBody>
            <DialogFooter showCloseButton />
          </>
        ) : null}
      </DetailDialogContent>
    </Dialog>
  );
}

function UsageTable({
  usage,
  canLoadMore,
  onLoadMore,
}: {
  usage: UsageEvent[];
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<
    "all" | "errors" | "success" | "api_key"
  >("all");
  const [selected, setSelected] = useState<UsageEvent | null>(null);
  const filtered = usage.filter((event) => {
    const matchesFilter =
      filter === "all" ||
      (filter === "errors" && event.statusCode >= 400) ||
      (filter === "success" && event.statusCode < 400) ||
      (filter === "api_key" && event.authMethod === "api_key");
    return (
      matchesFilter &&
      matchesSearch(
        [
          event.method,
          event.path,
          event.statusCode,
          event.requestId,
          event.apiKeyId,
          event.userId,
          event.errorCode,
        ],
        query,
      )
    );
  });

  return (
    <SectionCard
      description={
        <>
          {filtered.length} of {usage.length} loaded request records
        </>
      }
      title="API usage"
    >
      <TableToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder="Search route, request, API key, or user"
          />
          <ToggleGroup
            aria-label="Usage filter"
            className="max-w-full overflow-x-auto"
            onValueChange={(value) => {
              if (value) setFilter(value as typeof filter);
            }}
            value={filter}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
            <ToggleGroupItem value="success">OK</ToggleGroupItem>
            <ToggleGroupItem value="api_key">API key</ToggleGroupItem>
          </ToggleGroup>
      </TableToolbar>
        <TableFrame className="hidden @3xl/page:block">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[42%]">Request</TableHead>
                <TableHead className="w-[12%]">Status</TableHead>
                <TableHead className="w-[16%]">Auth</TableHead>
                <TableHead className="w-[18%]">API key / user</TableHead>
                <TableHead className="w-[12%] text-right">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((event) => (
                <TableRow
                  className="cursor-pointer"
                  key={event.id}
                  onClick={() => setSelected(event)}
                >
                  <TableCell className="min-w-0">
                    <div className="min-w-0">
                      <p className="font-medium">{event.method}</p>
                      <p className="truncate text-sm text-muted-foreground">
                        {event.path}
                      </p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      tone={event.statusCode >= 400 ? "bad" : "good"}
                    >
                      {event.statusCode}
                    </StatusBadge>
                  </TableCell>
                  <TableCell>{event.authMethod ?? "unknown"}</TableCell>
                  <TableCell className="min-w-0">
                    <p className="truncate font-mono text-xs">
                      {event.apiKeyId ?? event.userId ?? "None"}
                    </p>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {formatDate(event.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 ? (
                <EmptyTableRow colSpan={5}>
                  No usage events match this filter.
                </EmptyTableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
        <div className="grid gap-2 @3xl/page:hidden">
          {filtered.map((event) => (
            <button
              className="grid gap-2 rounded-lg border bg-background p-3 text-left"
              key={event.id}
              onClick={() => setSelected(event)}
              type="button"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">{event.method}</span>
                <StatusBadge tone={event.statusCode >= 400 ? "bad" : "good"}>
                  {event.statusCode}
                </StatusBadge>
              </div>
              <span className="truncate text-sm text-muted-foreground">
                {event.path}
              </span>
              <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>{event.authMethod ?? "unknown"}</span>
                <span>{formatDate(event.createdAt)}</span>
              </div>
            </button>
          ))}
          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No usage events match this filter.
            </p>
          ) : null}
        </div>
        <LoadMoreMarker canLoadMore={canLoadMore} onLoadMore={onLoadMore} />
        <UsageDetailDialog event={selected} onClose={() => setSelected(null)} />
    </SectionCard>
  );
}

function ActivityTable({
  emailEvents,
  canLoadMore,
  onLoadMore,
  onResend,
  resendingId,
}: {
  emailEvents: EmailEvent[];
  canLoadMore: boolean;
  onLoadMore: () => void;
  onResend: (event: EmailEvent) => void;
  resendingId?: string;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<EmailEvent["status"] | "all">("all");
  const [selected, setSelected] = useState<EmailEvent | null>(null);
  const filtered = emailEvents.filter((event) => {
    const matchesFilter = filter === "all" || event.status === filter;
    return (
      matchesFilter &&
      matchesSearch(
        [
          event.to,
          event.subject,
          event.status,
          event.provider,
          event.error,
          event.requestId,
          event.jobId,
          event.apiKeyId,
          event.userId,
        ],
        query,
      )
    );
  });

  function resend(event: EmailEvent, clickEvent: React.MouseEvent) {
    clickEvent.stopPropagation();
    onResend(event);
  }

  return (
    <SectionCard
      description={
        <>
          {filtered.length} of {emailEvents.length} loaded queue and delivery records
        </>
      }
      title="Email events"
    >
      <TableToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder="Search recipient, subject, error, API key, or user"
          />
          <ToggleGroup
            aria-label="Email event filter"
            className="max-w-full overflow-x-auto"
            onValueChange={(value) => {
              if (value) setFilter(value as typeof filter);
            }}
            value={filter}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="failed">Failed</ToggleGroupItem>
            <ToggleGroupItem value="processing">Processing</ToggleGroupItem>
            <ToggleGroupItem value="queued">Queued</ToggleGroupItem>
            <ToggleGroupItem value="sent">Sent</ToggleGroupItem>
          </ToggleGroup>
      </TableToolbar>
        <TableFrame className="hidden @4xl/page:block">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Message</TableHead>
                <TableHead className="w-[132px]">Status</TableHead>
                <TableHead className="w-[104px]">Provider</TableHead>
                <TableHead className="hidden w-[150px] @5xl/page:table-cell">API key / user</TableHead>
                <TableHead className="hidden w-[18%] @6xl/page:table-cell">Error</TableHead>
                <TableHead className="w-[156px] text-right">Created</TableHead>
                <TableHead className="w-[124px] text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((event) => (
                <TableRow
                  className="cursor-pointer"
                  key={event.id}
                  onClick={() => setSelected(event)}
                >
                  <TableCell className="min-w-0">
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {event.to}
                      </p>
                      <p className="truncate text-sm text-muted-foreground">
                        {event.subject}
                      </p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge tone={emailStatusTone(event.status)}>
                      {event.status}
                    </StatusBadge>
                  </TableCell>
                  <TableCell>{event.provider ?? "pending"}</TableCell>
                  <TableCell className="hidden min-w-0 @5xl/page:table-cell">
                    <p className="truncate font-mono text-xs">
                      {event.apiKeyId ?? event.userId ?? "None"}
                    </p>
                  </TableCell>
                  <TableCell className="hidden truncate text-muted-foreground @6xl/page:table-cell">
                    {event.error ?? "None"}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {formatDate(event.createdAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    {event.status === "failed" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={resendingId === event.id}
                        onClick={(clickEvent) => resend(event, clickEvent)}
                      >
                        <RepeatIcon data-icon="inline-start" />
                        {resendingId === event.id ? "Retrying..." : "Resend"}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 ? (
                <EmptyTableRow colSpan={7}>
                  No email events match this filter.
                </EmptyTableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
        <div className="grid gap-2 @4xl/page:hidden">
          {filtered.map((event) => (
            <div
              className="grid gap-3 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted/30"
              key={event.id}
              onClick={() => setSelected(event)}
              onKeyDown={(keyEvent) => {
                if (keyEvent.key === "Enter" || keyEvent.key === " ") {
                  keyEvent.preventDefault();
                  setSelected(event);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <div className="grid min-w-0 gap-1">
                <p className="break-words text-sm font-medium leading-5">
                  {event.to}
                </p>
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <p className="truncate text-sm text-muted-foreground">
                    {event.subject}
                  </p>
                  <StatusBadge tone={emailStatusTone(event.status)}>
                    {event.status}
                  </StatusBadge>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{event.provider ?? "pending"}</span>
                <span>{formatDate(event.createdAt)}</span>
              </div>
              {event.error ? (
                <p className="line-clamp-2 text-sm text-muted-foreground">
                  {event.error}
                </p>
              ) : null}
              {event.status === "failed" ? (
                <Button
                  className="justify-self-start"
                  size="sm"
                  variant="outline"
                  disabled={resendingId === event.id}
                  onClick={(clickEvent) => resend(event, clickEvent)}
                >
                  <RepeatIcon data-icon="inline-start" />
                  {resendingId === event.id ? "Retrying..." : "Resend"}
                </Button>
              ) : null}
            </div>
          ))}
          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No email events match this filter.
            </p>
          ) : null}
        </div>
        <LoadMoreMarker canLoadMore={canLoadMore} onLoadMore={onLoadMore} />
        <EmailDetailDialog event={selected} onClose={() => setSelected(null)} />
    </SectionCard>
  );
}

function LogsPanel({
  logs,
  canLoadMore,
  onLoadMore,
}: {
  logs: AppLog[];
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AppLog["level"] | "all">("all");
  const [selected, setSelected] = useState<AppLog | null>(null);
  const filtered = logs.filter((log) => {
    const matchesFilter = filter === "all" || log.level === filter;
    return (
      matchesFilter &&
      matchesSearch(
        [
          log.level,
          log.message,
          log.path,
          log.requestId,
          log.userId,
          JSON.stringify(log.metadata),
        ],
        query,
      )
    );
  });

  return (
    <SectionCard
      description={
        <>
          {filtered.length} of {logs.length} loaded operational signals
        </>
      }
      title="System logs"
    >
      <TableToolbar>
          <TableSearch
            value={query}
            onChange={setQuery}
            placeholder="Search message, path, request, user, or metadata"
          />
          <ToggleGroup
            aria-label="Log level filter"
            className="max-w-full overflow-x-auto"
            onValueChange={(value) => {
              if (value) setFilter(value as typeof filter);
            }}
            value={filter}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="error">Error</ToggleGroupItem>
            <ToggleGroupItem value="warn">Warn</ToggleGroupItem>
            <ToggleGroupItem value="info">Info</ToggleGroupItem>
            <ToggleGroupItem value="debug">Debug</ToggleGroupItem>
          </ToggleGroup>
      </TableToolbar>
        <TableFrame className="hidden @3xl/page:block">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[50%]">Signal</TableHead>
                <TableHead className="w-[20%]">Path</TableHead>
                <TableHead className="hidden w-[18%] @5xl/page:table-cell">
                  Request / user
                </TableHead>
                <TableHead className="w-[12%] text-right">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((log) => (
                <TableRow
                  className="cursor-pointer"
                  key={log.id}
                  onClick={() => setSelected(log)}
                >
                  <TableCell className="min-w-0">
                    <div className="flex min-w-0 items-center gap-3">
                      <StatusBadge tone={logTone(log.level)}>
                        {log.level}
                      </StatusBadge>
                      <span className="block min-w-0 truncate">{log.message}</span>
                    </div>
                  </TableCell>
                  <TableCell className="truncate text-muted-foreground">
                    {log.path ?? "None"}
                  </TableCell>
                  <TableCell className="hidden min-w-0 @5xl/page:table-cell">
                    <p className="truncate font-mono text-xs">
                      {log.requestId ?? log.userId ?? "None"}
                    </p>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {formatDate(log.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 ? (
                <EmptyTableRow colSpan={4}>
                  No logs match this filter.
                </EmptyTableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableFrame>
        <div className="grid gap-2 @3xl/page:hidden">
          {filtered.map((log) => (
            <button
              className="grid gap-2 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted/30"
              key={log.id}
              onClick={() => setSelected(log)}
              type="button"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 line-clamp-2 text-sm font-medium leading-5">
                  {log.message}
                </p>
                <StatusBadge tone={logTone(log.level)}>{log.level}</StatusBadge>
              </div>
              <p className="truncate text-sm text-muted-foreground">
                {log.path ?? "No path"}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="min-w-0 truncate font-mono">
                  {log.requestId ?? log.userId ?? "No request"}
                </span>
                <span>{formatDate(log.createdAt)}</span>
              </div>
            </button>
          ))}
          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No logs match this filter.
            </p>
          ) : null}
        </div>
        <LoadMoreMarker canLoadMore={canLoadMore} onLoadMore={onLoadMore} />
        <LogDetailDialog log={selected} onClose={() => setSelected(null)} />
    </SectionCard>
  );
}

function LoadingDashboard() {
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function DashboardSidebar({
  session,
  manager,
  activePage,
}: {
  session: AuthSession;
  manager: boolean;
  activePage: DashboardPage;
}) {
  const { setOpenMobile } = useSidebar();
  const collapsed = useSidebarCollapsed();
  const pages = dashboardPages.filter((page) => !page.managerOnly || manager);

  return (
    <Sidebar>
      <SidebarHeader className="p-3">
        <a
          aria-label={`${branding.name} overview`}
          className={cn(
            "flex h-11 items-center gap-3 rounded-lg px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
            collapsed && "justify-center px-0",
          )}
          href={dashboardPagePath("overview")}
          onClick={() => setOpenMobile(false)}
        >
          <BrandLogo />
          {collapsed ? null : (
            <span className="grid min-w-0 gap-0.5 text-left">
              <span className="truncate text-sm font-medium">{branding.name}</span>
              <span className="truncate text-[11.5px] text-faint">{branding.tagline}</span>
            </span>
          )}
        </a>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Dashboard">
          {dashboardGroups.map((group) => {
            const groupPages = pages.filter((page) => page.group === group);
            if (groupPages.length === 0) return null;
            return (
              <SidebarGroup key={group} label={group}>
                {groupPages.map((page) => {
                  const Icon = page.icon;
                  return (
                    <SidebarNavLink
                      active={activePage === page.id}
                      href={dashboardPagePath(page.id)}
                      icon={<Icon />}
                      key={page.id}
                      label={page.label}
                      onNavigate={() => setOpenMobile(false)}
                    />
                  );
                })}
              </SidebarGroup>
            );
          })}
        </nav>
      </SidebarContent>
      <SidebarFooter className="p-3">
        <div className={cn("flex items-center gap-3 px-1.5", collapsed && "justify-center px-0")}>
          <Avatar className="size-8 rounded-lg" title={session.user.email}>
            <AvatarFallback className="rounded-lg font-mono text-xs">
              {session.user.email.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          {collapsed ? null : (
            <span className="grid min-w-0 text-left">
              <span className="truncate text-sm font-medium">{session.user.email}</span>
              <span className="truncate text-[11.5px] text-faint">{session.user.role}</span>
            </span>
          )}
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

export function Dashboard({
  session,
  onLogout,
  onSessionChange,
}: {
  session: AuthSession;
  onLogout: () => void;
  onSessionChange: (session: AuthSession) => void;
}) {
  const tenantSlug = session.tenant?.slug ?? null;
  // No token means a signed-in user: requests carry the session cookie.
  const client = useMemo(
    () => api.withToken(session.token, tenantSlug),
    [session.token, tenantSlug],
  );
  // Cached data is per token (or user) *and* tenant, so switching tenants
  // never shows another tenant's rows.
  const cacheKey = `${sessionCacheId(session)}:${session.tenant?.id ?? "none"}`;

  async function switchTenant(slug: string) {
    const next = await loadSession(session.token || null, slug);
    rememberTenant(next);
    onSessionChange(next);
  }
  const queryClient = useQueryClient();
  const manager = canManage(session);
  const [scope, setScope] = useState<DashboardScope>(manager ? "all" : "mine");
  const [usageLimit, setUsageLimit] = useState(tablePageSize);
  const [emailEventsLimit, setEmailEventsLimit] = useState(tablePageSize);
  const [logsLimit, setLogsLimit] = useState(tablePageSize);
  const [renewedKey, setRenewedKey] =
    useState<RenewApiKeyResponse | null>(null);
  const [activePage, setActivePage] = useState<DashboardPage>(() =>
    dashboardPageFromPath(window.location.hash),
  );
  const activePageMeta =
    dashboardPages.find((page) => page.id === activePage) ?? dashboardPages[0];

  useEffect(() => {
    function syncRoute() {
      setActivePage(dashboardPageFromPath(window.location.hash));
    }

    window.addEventListener("hashchange", syncRoute);
    syncRoute();
    return () => window.removeEventListener("hashchange", syncRoute);
  }, []);

  useEffect(() => {
    if (!activePageMeta.managerOnly || manager) return;
    window.location.hash = dashboardPagePath("overview");
  }, [activePageMeta.managerOnly, manager]);

  useEffect(() => {
    document.title = `${activePageMeta.label} | ${branding.name}`;
  }, [activePageMeta.label]);

  useEffect(() => {
    setUsageLimit(tablePageSize);
    setEmailEventsLimit(tablePageSize);
    setLogsLimit(tablePageSize);
  }, [scope]);

  const summaryQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "summary", scope],
    queryFn: () => client.dashboard(scope),
    enabled: activePage === "overview",
  });
  const analyticsQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "analytics", scope],
    queryFn: () => client.analytics(scope),
    enabled: activePage === "overview" || activePage === "analytics",
  });
  const providersQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "providers"],
    queryFn: () => client.providers(),
    enabled: activePage === "settings",
  });
  const usageQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "usage", scope, usageLimit],
    queryFn: () => client.usage(scope, usageLimit),
    enabled: activePage === "usage",
  });
  const emailEventsQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "email-events", scope, emailEventsLimit],
    queryFn: () => client.emailEvents(scope, emailEventsLimit),
    enabled: activePage === "emails",
  });
  const logsQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "logs", scope, logsLimit],
    queryFn: () => client.logs(scope, logsLimit),
    enabled: activePage === "logs",
  });
  const usersQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "users"],
    queryFn: () => client.users(),
    enabled: activePage === "users" && manager,
  });
  const apiKeysQuery = useQuery({
    queryKey: ["dashboard", cacheKey, "api-keys"],
    queryFn: () => client.apiKeys(),
    enabled: activePage === "users" && manager,
  });
  const resendMutation = useMutation({
    mutationFn: (event: EmailEvent) => client.resendEmailEvent(event.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["dashboard", cacheKey],
      });
    },
  });
  const providersMutation = useMutation({
    mutationFn: (config: ProvidersConfigInput) =>
      client.updateProviders(config),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["dashboard", cacheKey],
      });
    },
  });
  const revokeApiKeyMutation = useMutation({
    mutationFn: (apiKey: DashboardApiKey) => client.revokeApiKey(apiKey.id),
    onSuccess: async () => {
      setRenewedKey(null);
      await queryClient.invalidateQueries({
        queryKey: ["dashboard", cacheKey],
      });
    },
  });
  const renewApiKeyMutation = useMutation({
    mutationFn: (apiKey: DashboardApiKey) => client.renewApiKey(apiKey.id),
    onSuccess: async (response) => {
      setRenewedKey(response);
      await queryClient.invalidateQueries({
        queryKey: ["dashboard", cacheKey],
      });
    },
  });

  const summary = summaryQuery.data ?? null;
  const analytics = analyticsQuery.data ?? null;
  const providers = providersQuery.data?.providers ?? [];
  const usage = usageQuery.data?.usage ?? [];
  const emailEvents = emailEventsQuery.data?.emailEvents ?? [];
  const logs = logsQuery.data?.logs ?? [];
  const users = usersQuery.data?.users ?? [];
  const apiKeys = apiKeysQuery.data?.apiKeys ?? [];
  const isFetching =
    summaryQuery.isFetching ||
    analyticsQuery.isFetching ||
    providersQuery.isFetching ||
    usageQuery.isFetching ||
    emailEventsQuery.isFetching ||
    logsQuery.isFetching ||
    usersQuery.isFetching ||
    apiKeysQuery.isFetching;
  const dashboardError = [
    summaryQuery.error,
    analyticsQuery.error,
    providersQuery.error,
    usageQuery.error,
    emailEventsQuery.error,
    logsQuery.error,
    usersQuery.error,
    apiKeysQuery.error,
    resendMutation.error,
    providersMutation.error,
    revokeApiKeyMutation.error,
    renewApiKeyMutation.error,
  ].find((queryError) => queryError instanceof Error);
  const error = dashboardError instanceof Error ? dashboardError.message : null;

  function updateScope(nextScope: DashboardScope) {
    if (nextScope === "all" && !manager) return;
    setScope(nextScope);
  }

  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: ["dashboard", cacheKey],
    });
  }

  function renderPage() {
    if (activePage === "tenant") {
      return <TenantPage cacheKey={cacheKey} client={client} session={session} />;
    }
    if (activePage === "ai") {
      return <AiPage cacheKey={cacheKey} client={client} session={session} />;
    }
    if (activePage === "services") {
      return <ServicesPage cacheKey={cacheKey} client={client} session={session} />;
    }
    if (activePage === "workflows") {
      return <WorkflowsPage cacheKey={cacheKey} client={client} session={session} />;
    }

    if (activePage === "overview") {
      if (summaryQuery.isLoading || analyticsQuery.isLoading)
        return <LoadingDashboard />;
      if (!summary || !analytics) return null;
      return (
        <>
          <Card className="shadow-none">
            <CardHeader className="gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
              <div>
                <CardDescription className="text-[12px] font-medium text-dim">
                  {scope === "all" ? "All workspace data" : "Current account"}
                </CardDescription>
                <CardTitle className="mt-2 max-w-[28ch] text-[22px] leading-tight font-medium tracking-tight text-balance sm:text-[28px]">
                  {summary.totals.failedEmails24h > 0
                    ? `${formatCount(summary.totals.failedEmails24h)} failed ${
                        summary.totals.failedEmails24h === 1 ? "email" : "emails"
                      } in the last 24 hours.`
                    : "No failed emails in the last 24 hours."}
                </CardTitle>
              </div>
              <StatusBadge
                tone={summary.totals.failedEmails24h > 0 ? "bad" : "good"}
              >
                {summary.totals.failedEmails24h > 0 ? "attention" : "stable"}
              </StatusBadge>
            </CardHeader>
          </Card>
          <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <MetricCard
              label="Requests, 24h"
              value={formatCount(summary.totals.requests24h)}
              hint={`${formatCount(summary.totals.requests)} all time`}
              icon={ActivityIcon}
            />
            <MetricCard
              label="Emails, 24h"
              value={formatCount(summary.totals.emails24h)}
              hint={`${formatCount(summary.totals.emails)} all time`}
              icon={MailIcon}
            />
            <MetricCard
              label="Failure rate"
              value={formatPercent(analytics.totals.failureRate)}
              hint={`${formatCount(summary.totals.errors24h)} API errors in 24h`}
              icon={AlertTriangleIcon}
            />
            <MetricCard
              label="Average latency"
              value={`${formatCount(analytics.totals.averageDurationMs)}ms`}
              hint="Across authenticated API routes"
              icon={Clock3Icon}
            />
          </section>
          <p className="text-sm text-muted-foreground">
            Breakdowns by status, provider and route are on{" "}
            <a className="text-foreground underline underline-offset-4 hover:text-signal" href={dashboardPagePath("analytics")}>
              Analytics
            </a>
            .
          </p>
        </>
      );
    }

    if (activePage === "analytics") {
      if (analyticsQuery.isLoading) return <LoadingDashboard />;
      return analytics ? <AnalyticsPanel analytics={analytics} /> : null;
    }
    if (activePage === "users") {
      if (!manager) return null;
      if (usersQuery.isLoading || apiKeysQuery.isLoading)
        return <LoadingDashboard />;
      return (
        <div className="grid gap-4">
          <UsersTable users={users} />
          <ApiKeysTable
            apiKeys={apiKeys}
            renewedKey={renewedKey}
            pendingKeyActionId={
              revokeApiKeyMutation.variables?.id ??
              renewApiKeyMutation.variables?.id
            }
            onRevoke={(apiKey) => revokeApiKeyMutation.mutate(apiKey)}
            onRenew={(apiKey) => renewApiKeyMutation.mutate(apiKey)}
            onDismissRenewed={() => setRenewedKey(null)}
          />
        </div>
      );
    }
    if (activePage === "emails") {
      if (emailEventsQuery.isLoading) return <LoadingDashboard />;
      return (
        <ActivityTable
          emailEvents={emailEvents}
          canLoadMore={emailEvents.length >= emailEventsLimit && emailEventsLimit < maxTableLimit}
          onLoadMore={() =>
            setEmailEventsLimit((limit) => Math.min(limit + tablePageSize, maxTableLimit))
          }
          onResend={(event) => resendMutation.mutate(event)}
          resendingId={resendMutation.variables?.id}
        />
      );
    }
    if (activePage === "usage") {
      if (usageQuery.isLoading) return <LoadingDashboard />;
      return (
        <UsageTable
          usage={usage}
          canLoadMore={usage.length >= usageLimit && usageLimit < maxTableLimit}
          onLoadMore={() =>
            setUsageLimit((limit) => Math.min(limit + tablePageSize, maxTableLimit))
          }
        />
      );
    }
    if (activePage === "logs") {
      if (logsQuery.isLoading) return <LoadingDashboard />;
      return (
        <LogsPanel
          logs={logs}
          canLoadMore={logs.length >= logsLimit && logsLimit < maxTableLimit}
          onLoadMore={() =>
            setLogsLimit((limit) => Math.min(limit + tablePageSize, maxTableLimit))
          }
        />
      );
    }

    if (providersQuery.isLoading) return <LoadingDashboard />;

    return (
      <section className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.75fr)]">
        <div className="grid gap-4">
          {session.platformAdmin ? <SignInSettings cacheKey={cacheKey} client={client} /> : null}
          {manager ? (
            <RegisterUserPanel
              client={client}
              disabled={!manager}
              onRegistered={refresh}
            />
          ) : null}
          <SendEmailPanel client={client} onSent={refresh} />
        </div>
        <div className="grid gap-4">
          <ProviderRail
            providers={providers}
            manager={manager}
            pending={providersMutation.isPending}
            onUpdate={(config) => providersMutation.mutate(config)}
          />
          <AccountSecurity cacheKey={cacheKey} client={client} session={session} />
          <SectionCard
            contentClassName="gap-3 text-sm"
            description="Current authentication context"
            title="Access"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Manager access</span>
              <StatusBadge tone={manager ? "good" : "neutral"}>
                {manager ? "enabled" : "limited"}
              </StatusBadge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">Scopes</span>
              <span className="text-right font-medium">
                {session.scopes.join(", ")}
              </span>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <ShieldCheckIcon data-icon="inline-start" />
              <span>
                {session.method === "session"
                  ? "Signed in with your account (session cookie)."
                  : "API-key sign-ins are kept for this browser tab only."}
              </span>
            </div>
          </SectionCard>
        </div>
      </section>
    );
  }

  return (
    <SidebarProvider>
      <DashboardSidebar
        activePage={activePage}
        manager={manager}
        session={session}
      />
      <SidebarInset className="@container/page">
        <header className="sticky top-0 z-10 border-b border-line bg-ink/85 px-3 py-2.5 backdrop-blur-md sm:px-6 lg:px-8">
          {/* Phones: title and the two icon buttons on one row, then the
              tenant and scope controls across the full width below. */}
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2.5">
            <div className="order-1 flex min-w-0 flex-1 items-center gap-2.5">
              <SidebarTrigger className="-ml-1 shrink-0" />
              <div className="min-w-0">
                <h1 className="pixel-type block truncate text-[13px] leading-6 sm:text-[15px]">
                  {activePageMeta.label}
                </h1>
                <p className="hidden truncate text-xs text-dim md:block">
                  {activePageMeta.description}
                </p>
              </div>
            </div>
            <div className="order-3 flex w-full min-w-0 items-center gap-2 sm:order-2 sm:w-auto">
              <div className="min-w-0 flex-1 sm:flex-none">
                <TenantSwitcher client={client} onSwitch={switchTenant} session={session} />
              </div>
              {activePageMeta.scoped ? (
                <ScopeSwitch
                  scope={scope}
                  disabled={!manager}
                  onChange={updateScope}
                />
              ) : null}
            </div>
            <div className="order-2 flex shrink-0 items-center gap-1 sm:order-3">
              <Button
                aria-label="Refresh dashboard"
                disabled={isFetching}
                onClick={() => void refresh()}
                size="icon"
                variant="ghost"
              >
                <RefreshCwIcon className={isFetching ? "animate-spin" : undefined} />
              </Button>
              <Button
                aria-label="Sign out"
                onClick={onLogout}
                size="icon"
                variant="ghost"
              >
                <LogOutIcon />
              </Button>
            </div>
          </div>
        </header>

        <section
          className="flex min-w-0 flex-col gap-4 p-3 sm:gap-5 sm:p-6 lg:p-8"
        >
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {renderPage()}
        </section>
      </SidebarInset>
    </SidebarProvider>
  );
}
