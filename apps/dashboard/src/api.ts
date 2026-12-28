import ky, { HTTPError, NetworkError, TimeoutError, type KyInstance } from "ky";
import { ApiUnreachableError } from "./api-error";
import { defaultApiBase } from "./config";

export { defaultApiBase };

export type UserRole = "admin" | "manager" | "user" | "service";
export type AuthMethod = "service_key" | "api_key" | "session";
export type DashboardScope = "mine" | "all";

export type AuthUser = {
  id: string;
  email: string;
  name?: string | null;
  role: UserRole;
};

export type TenantRole = "owner" | "admin" | "member";

export type TenantSummary = {
  id: string;
  slug: string;
  name: string;
  role: TenantRole;
};

export type AuthSession = {
  /** Bearer token (API key or service key); empty for a signed-in (cookie) session. */
  token: string;
  user: AuthUser;
  scopes: string[];
  method: AuthMethod;
  tenant: TenantSummary | null;
  platformAdmin: boolean;
};

export type AuthResponse = {
  user: AuthUser;
  auth: {
    method: AuthMethod;
    provider: "internal" | "better-auth";
    providerId?: string | null;
    scopes: string[];
  };
  tenant: TenantSummary | null;
  platformAdmin: boolean;
};

export type TenantSettings = {
  requestsPerMinute?: number;
  emailsPerMinute?: number;
  allowPlatformProviders?: boolean;
  enforceVerifiedDomains?: boolean;
  allowAdhocSmtp?: boolean;
};

export type Tenant = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended";
  settings: TenantSettings;
  role: TenantRole | null;
  createdAt: string;
  updatedAt: string;
};

export type TenantMember = {
  userId: string;
  email: string;
  name: string | null;
  status: "active" | "disabled";
  role: TenantRole;
  apiKeyCount: number;
  joinedAt: string;
  lastSeenAt: string | null;
};

export type TenantDomain = {
  id: string;
  domain: string;
  status: "pending" | "verified";
  verifiedAt: string | null;
  createdAt: string;
  verification: { type: "TXT"; name: string; value: string };
};

export type TenantProvider = {
  id: string;
  name: string;
  type: "smtp" | "zoho" | "resend" | "ses" | "acs";
  priority: number;
  enabled: boolean;
  config: {
    /** SMTP and Zoho. */
    host?: string;
    port?: number;
    user?: string;
    tls?: "auto" | "starttls" | "implicit";
    /** Resend endpoint override, or the ACS resource endpoint. */
    endpoint?: string;
    /** Amazon SES. */
    region?: string;
    accessKeyId?: string;
    configurationSet?: string;
    defaultFrom?: string;
  };
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreateTenantProviderInput = {
  name: string;
  type: TenantProvider["type"];
  priority?: number;
  enabled?: boolean;
  config: TenantProvider["config"];
  secret: string;
};

export type TestTenantProviderInput = {
  to: string;
  subject?: string;
  text?: string;
  html?: string;
};

/** Answer of a provider test send. A provider refusal is ok: false, not an HTTP error. */
export type TenantProviderTestResult =
  | {
      ok: true;
      messageId: string;
      provider: Pick<TenantProvider, "id" | "name" | "type">;
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      retryable: boolean;
      provider: Pick<TenantProvider, "id" | "name" | "type">;
      durationMs: number;
    };

export type TenantInvitation = {
  id: string;
  email: string;
  role: TenantRole;
  status: string;
  expiresAt: string;
  createdAt: string;
};

/**
 * Identifies whose data is cached: the token, or the user for a cookie session.
 * Query keys include it so another sign-in never sees stale rows.
 */
export function sessionCacheId(session: AuthSession): string {
  return session.token || `session:${session.user.id}`;
}

/** Build the session object the dashboard keeps from an /auth/me response. */
export function toSession(token: string, response: AuthResponse): AuthSession {
  return {
    token,
    user: response.user,
    scopes: response.auth.scopes,
    method: response.auth.method,
    tenant: response.tenant,
    platformAdmin: response.platformAdmin,
  };
}

export type ProviderStatus = {
  name: "smtp" | "zoho" | "resend";
  order: number;
  role: "primary" | "fallback" | "disabled";
  configured: boolean;
  host?: string;
  endpoint?: string;
  accounts?: string[];
};

export type ProvidersResponse = {
  order: ProviderStatus["name"][];
  primary?: ProviderStatus["name"];
  fallback?: ProviderStatus["name"];
  providers: ProviderStatus[];
};

export type ProvidersConfigInput = {
  order?: ProviderStatus["name"][];
  enabled?: Partial<Record<ProviderStatus["name"], boolean>>;
};

export type UsageEvent = {
  id: string;
  userId: string | null;
  apiKeyId: string | null;
  authMethod: AuthMethod | null;
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  userAgent: string | null;
  ip: string | null;
  errorCode: string | null;
  createdAt: string;
};

export type DashboardSummary = {
  totals: {
    requests: number;
    requests24h: number;
    errors24h: number;
    emails: number;
    emails24h: number;
    failedEmails24h: number;
  };
  recentUsage: UsageEvent[];
};

export type DashboardAnalytics = {
  range: {
    since: string;
    until: string;
  };
  totals: {
    requests: number;
    errors: number;
    emails: number;
    failedEmails: number;
    activeUsers: number;
    averageDurationMs: number;
    failureRate: number;
  };
  requestsByStatus: Array<{ name: string; count: number }>;
  emailsByStatus: Array<{ name: string; count: number }>;
  emailsByProvider: Array<{ name: string; count: number }>;
  topRoutes: Array<{
    path: string;
    method: string;
    requests: number;
    errors: number;
    averageDurationMs: number;
  }>;
};

export type EmailEvent = {
  id: string;
  userId: string | null;
  apiKeyId: string | null;
  requestId: string | null;
  jobId: string | null;
  to: string;
  subject: string;
  status: "queued" | "processing" | "sent" | "failed";
  provider: TenantProvider["type"] | null;
  messageId: string | null;
  error: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type AppLog = {
  id: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  requestId: string | null;
  userId: string | null;
  path: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type DashboardUser = {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  tenantRole?: TenantRole;
  status: "active" | "disabled";
  apiKeyCount: number;
  requestCount: number;
  emailCount: number;
  lastSeenAt: string | null;
  createdAt: string;
};

export type DashboardApiKey = {
  id: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  userRole: UserRole;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};

export type RegisterUserInput = {
  email: string;
  name?: string;
  scopes?: string[];
};

export type RegisterUserResponse = AuthResponse & {
  apiKey: {
    id: string;
    name: string;
    keyPrefix: string;
    token: string;
    scopes: string[];
    expiresAt: string | null;
    createdAt: string;
  };
};

export type RenewApiKeyResponse = {
  id: string;
  name: string;
  keyPrefix: string;
  token: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
  revokedKeyId: string;
};

export type RevokeApiKeyResponse = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string;
};

export type SendEmailInput = {
  from?: string;
  to: string | string[];
  /** Required unless `template` is given. */
  subject?: string;
  text?: string;
  html?: string;
  /** A stored email template (id or slug) instead of subject, text and html. */
  template?: { id: string; variables?: Record<string, unknown> };
  tags?: Array<{ name: string; value: string }>;
};

export type TemplateVariable = {
  name: string;
  description?: string;
  required: boolean;
  sample?: string;
};

export type EmailTemplate = {
  id: string;
  /** Null when the template is in no folder. */
  folderId: string | null;
  slug: string;
  name: string;
  description: string | null;
  subject: string;
  html: string;
  /** Null: derived from the HTML when rendering. */
  text: string | null;
  variables: TemplateVariable[];
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
};

export type EmailTemplateInput = {
  folderId?: string | null;
  slug: string;
  name: string;
  description?: string | null;
  subject: string;
  html: string;
  text?: string | null;
  variables: TemplateVariable[];
};

/** A folder that groups email templates. */
export type TemplateFolder = {
  id: string;
  name: string;
  templateCount: number;
  createdAt: string;
  updatedAt: string;
};

/** A starter template from the built-in library (not stored). */
export type LibraryTemplate = {
  key: string;
  name: string;
  description: string;
  subject: string;
  html: string;
  text: string;
  variables: TemplateVariable[];
};

export type RenderedTemplate = {
  subject: string;
  html: string;
  text: string;
  /** Required variables that were missing or empty. */
  missing: string[];
};

export type TemplatePreviewInput = {
  subject: string;
  html: string;
  text?: string | null;
  variables: TemplateVariable[];
  values?: Record<string, unknown>;
  to?: string;
};

export type AiProviderType = "anthropic" | "openai" | "gemini";

export type AiProvider = {
  id: string;
  name: string;
  type: AiProviderType;
  priority: number;
  enabled: boolean;
  config: {
    baseUrl?: string;
    models?: string[];
    defaultModel?: string;
    pricing?: Record<string, { inputPerMTok: number; outputPerMTok: number }>;
  };
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreateAiProviderInput = {
  name: string;
  type: AiProviderType;
  priority?: number;
  enabled?: boolean;
  config?: AiProvider["config"];
  secret: string;
};

export type AiModels = {
  defaultModel: string | null;
  providers: Array<{
    source: "tenant" | "platform";
    name: string;
    type: AiProviderType;
    models: string[];
    defaultModel: string | null;
  }>;
};

export type AiChatInput = {
  model?: string;
  fallbackModels?: string[];
  prompt?: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
};

export type AiChatResult = {
  text: string;
  json?: unknown;
  model: string;
  provider: AiProviderType;
  providerName: string;
  source: "tenant" | "platform";
  finishReason: string | null;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  costUsd: number | null;
  latencyMs: number;
  attempts: Array<{ provider: string; model: string; error: string }>;
};

export type WorkflowSchedule = { cron: string; timezone?: string; input?: Record<string, unknown> };

export type Workflow = {
  id: string;
  name: string;
  description: string | null;
  definition: Record<string, unknown>;
  enabled: boolean;
  schedule: WorkflowSchedule | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type WorkflowStepState = {
  status: "pending" | "running" | "succeeded" | "failed" | "skipped";
  output?: unknown;
  error?: string;
  attempts?: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
};

export type WorkflowRun = {
  id: string;
  workflowId: string;
  workflowVersion: number;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  trigger: string;
  input: Record<string, unknown>;
  steps: Record<string, WorkflowStepState>;
  output: unknown;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type WorkflowInput = {
  name: string;
  description?: string | null;
  definition: Record<string, unknown>;
  enabled?: boolean;
  schedule?: WorkflowSchedule | null;
};

/** GET /api/usage/ai: AI gateway statistics. Every provider attempt counts as a call. */
export type AiStatsReport = {
  days: number;
  /** Series points are hours up to 2 days, days beyond. */
  bucket: "hour" | "day";
  since: string;
  until: string;
  totals: {
    calls: number;
    succeeded: number;
    failed: number;
    /** Successful attempts after a failed one. */
    fallbacks: number;
    streamed: number;
    fromWorkflows: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    avgLatencyMs: number | null;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
  };
  models: Array<{
    model: string;
    provider: string;
    calls: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    lastUsedAt: string;
  }>;
  providers: Array<{
    provider: string;
    calls: number;
    failed: number;
    fallbacks: number;
    costUsd: number;
    avgLatencyMs: number | null;
  }>;
  series: Array<{ bucket: string; model: string; calls: number; failed: number; tokens: number; costUsd: number }>;
  errors: Array<{ error: string; provider: string; count: number; lastAt: string }>;
};

export type UsageReport = {
  days: number;
  rows: Array<{
    /** For "service" rows, provider is the service slug and model the account name. */
    kind: "email" | "ai" | "task" | "workflow" | "service";
    provider: string | null;
    model: string | null;
    units: number;
    failures: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  }>;
  daily: Array<{ day: string; kind: string; units: number; tokens: number }>;
  aiTokens: { used: number; limit: number; resetAt: string };
};

export type ServiceAuthType = "bearer" | "header" | "query" | "basic";

/** A built-in service the gateway knows how to call. */
export type ServicePreset = {
  id: string;
  label: string;
  description: string;
  baseUrl: string;
  authType: ServiceAuthType;
  /** Header or query parameter name, for "header" and "query" auth. */
  authName?: string;
  docsUrl: string;
};

export type ServiceAccountConfig = {
  baseUrl?: string;
  authType?: ServiceAuthType;
  authName?: string;
};

export type ServiceAccount = {
  id: string;
  service: string;
  name: string;
  priority: number;
  enabled: boolean;
  config: ServiceAccountConfig;
  /** Effective base URL (override or preset), null when unknown. */
  baseUrl: string | null;
  authType: ServiceAuthType;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreateServiceAccountInput = {
  service: string;
  name: string;
  priority?: number;
  enabled?: boolean;
  config?: ServiceAccountConfig;
  secret: string;
};

export type UpdateServiceAccountInput = Partial<Omit<CreateServiceAccountInput, "service">>;

export type ServiceCallInput = {
  service: string;
  /** Path under the service, may carry a query string, e.g. "search?q=x". */
  path: string;
  method: string;
  /** Raw request body, sent as JSON when given. */
  body?: string;
};

/** Install-wide sign-in settings (GET/PUT /settings/auth, platform admins). */
export type AuthSettings = {
  emailPassword: boolean;
  signUp: boolean;
  google: boolean;
  github: boolean;
  requireEmailVerification: boolean;
  /** Only these domains may create accounts; empty means any. */
  allowedEmailDomains: string[];
  blockLeakedPasswords: boolean;
  turnstile: boolean;
  /** Users may turn on two-factor sign-in. */
  twoFactor: boolean;
  /** The sign-in page offers "Use an API key or service key". */
  keySignIn: boolean;
};

/** Branding stored in the API: the same shape as branding.json, every field optional. */
export type BrandingOverrides = {
  name?: string;
  tagline?: string;
  /** A data URL of an uploaded image, an https URL or a site path. */
  logoUrl?: string | null;
  markUrl?: string | null;
  scheme?: "dark" | "light";
  colors?: Partial<Record<"ink" | "ink2" | "paper" | "dim" | "faint" | "line" | "signal", string>>;
  corners?: "sharp" | "soft" | "round";
  asciiArt?: boolean;
  landing?: { enabled?: boolean; headline?: string; headlineAccent?: string; subtext?: string };
};

export type BrandingSettingsView = { branding: BrandingOverrides; updatedAt: string | null };

export type AuthSettingsView = {
  /** What is stored: the env defaults until an admin changes them. */
  settings: AuthSettings;
  /** What applies once unconfigured integrations are switched off. */
  effective: AuthSettings;
  /** Which integrations have their keys set in the environment. */
  integrations: { google: boolean; github: boolean; turnstile: boolean };
  /** The env defaults. */
  defaults: AuthSettings;
};

/** Public sign-in options of this install (GET /auth/config). */
export type AuthPublicConfig = {
  appName: string;
  methods: { emailPassword: boolean; google: boolean; github: boolean };
  signUp: boolean;
  needsSetup: boolean;
  firstUserBecomesAdmin: boolean;
  requireEmailVerification: boolean;
  allowedEmailDomains: string[];
  /** Whether users may turn on two-factor sign-in. */
  twoFactor: boolean;
  keySignIn: boolean;
  turnstileSiteKey: string | null;
};

export type ServiceCallResult = {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  /** Account that answered (x-hub-service-account), null when absent. */
  account: string | null;
  /** Accounts tried (x-hub-attempts), null when absent. */
  attempts: number | null;
  durationMs: number;
};

export class ApiClient {
  private readonly client: KyInstance;

  constructor(
    apiBase = defaultApiBase,
    private readonly token?: string,
    private readonly tenant?: string,
  ) {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (tenant) headers["x-tenant-id"] = tenant;
    this.client = ky.create({
      prefix: `${apiBase.replace(/\/$/, "")}/api`,
      headers,
      // Signed-in dashboard users authenticate with the Better Auth session cookie.
      credentials: "include",
      timeout: 20_000,
    });
  }

  /**
   * A client for `token`, acting on `tenant` (id or slug) when given. Without a
   * token, requests rely on the Better Auth session cookie.
   */
  withToken(token: string | null | undefined, tenant?: string | null) {
    return new ApiClient(defaultApiBase, token || undefined, tenant ?? undefined);
  }

  private async json<T>(request: Promise<Response>): Promise<T> {
    try {
      const response = await request;
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof HTTPError) {
        // ky 2 reads the error body itself and puts it in error.data; the
        // response body is already used by then.
        type ErrorBody = { error?: { message?: string }; message?: string; requestId?: string };
        const data: unknown = error.data;
        const body: ErrorBody | null =
          data && typeof data === "object"
            ? (data as ErrorBody)
            : typeof data === "string"
              ? (() => {
                  try {
                    return JSON.parse(data) as ErrorBody;
                  } catch {
                    // An HTML error page or plain text: report the status instead.
                    return null;
                  }
                })()
              : null;
        // A 5xx without the API's JSON is the error page of a proxy or tunnel.
        if (!body && error.response.status >= 500) throw new ApiUnreachableError(error);
        const message =
          body?.error?.message ??
          body?.message ??
          `Request failed with status ${error.response.status}`;
        const requestId = body?.requestId ?? error.response.headers.get("x-request-id");
        throw new Error(requestId ? `${message} (request ${requestId})` : message);
      }
      if (error instanceof NetworkError || error instanceof TimeoutError) throw new ApiUnreachableError(error);
      throw error;
    }
  }

  login(token: string) {
    const client = new ApiClient(defaultApiBase, token);
    return client.me();
  }

  me() {
    return this.json<AuthResponse>(this.client.get("auth/me"));
  }

  dashboard(scope: DashboardScope = "mine") {
    return this.json<DashboardSummary>(
      this.client.get("dashboard", { searchParams: { scope, limit: "50" } }),
    );
  }

  analytics(scope: DashboardScope = "mine") {
    return this.json<DashboardAnalytics>(
      this.client.get("dashboard/analytics", {
        searchParams: { scope, limit: "50" },
      }),
    );
  }

  providers() {
    return this.json<ProvidersResponse>(this.client.get("emails/providers"));
  }

  updateProviders(input: ProvidersConfigInput) {
    return this.json<ProvidersResponse>(
      this.client.put("emails/providers", { json: input }),
    );
  }

  registerUser(input: RegisterUserInput) {
    return this.json<RegisterUserResponse>(
      this.client.post("auth/register", { json: input }),
    );
  }

  users() {
    return this.json<{ users: DashboardUser[] }>(
      this.client.get("dashboard/users", { searchParams: { limit: "100" } }),
    );
  }

  apiKeys() {
    return this.json<{ apiKeys: DashboardApiKey[] }>(
      this.client.get("dashboard/api-keys", { searchParams: { limit: "200" } }),
    );
  }

  revokeApiKey(id: string) {
    return this.json<RevokeApiKeyResponse>(
      this.client.delete(`auth/api-keys/${id}`),
    );
  }

  renewApiKey(id: string) {
    return this.json<RenewApiKeyResponse>(
      this.client.post(`auth/api-keys/${id}/renew`),
    );
  }

  usage(scope: DashboardScope = "mine", limit = 50) {
    return this.json<{ usage: UsageEvent[] }>(
      this.client.get("dashboard/usage", {
        searchParams: { scope, limit: String(limit) },
      }),
    );
  }

  emailEvents(scope: DashboardScope = "mine", limit = 50) {
    return this.json<{ emailEvents: EmailEvent[] }>(
      this.client.get("dashboard/email-events", {
        searchParams: { scope, limit: String(limit) },
      }),
    );
  }

  logs(scope: DashboardScope = "mine", limit = 50) {
    return this.json<{ logs: AppLog[] }>(
      this.client.get("dashboard/logs", {
        searchParams: { scope, limit: String(limit) },
      }),
    );
  }

  sendEmail(input: SendEmailInput) {
    return this.json<{ id: string; queued: true }>(
      this.client.post("emails", { json: input }),
    );
  }

  /** Tenants the caller belongs to; `all` (platform admins) lists every tenant. */
  tenants(all = false) {
    return this.json<{ tenants: Tenant[] }>(
      this.client.get("tenants", all ? { searchParams: { all: "true" } } : undefined),
    );
  }

  createTenant(input: { name: string; slug?: string }) {
    return this.json<Tenant>(this.client.post("tenants", { json: input }));
  }

  currentTenant() {
    return this.json<Tenant>(this.client.get("tenants/current"));
  }

  updateTenant(input: { name?: string; settings?: TenantSettings }) {
    return this.json<Tenant>(this.client.patch("tenants/current", { json: input }));
  }

  tenantMembers() {
    return this.json<{ members: TenantMember[] }>(this.client.get("tenants/current/members"));
  }

  addTenantMember(input: { email: string; role: TenantRole }) {
    return this.json<TenantMember>(this.client.post("tenants/current/members", { json: input }));
  }

  updateTenantMember(userId: string, role: TenantRole) {
    return this.json<{ userId: string; role: TenantRole }>(
      this.client.patch(`tenants/current/members/${userId}`, { json: { role } }),
    );
  }

  removeTenantMember(userId: string) {
    return this.json<{ deleted: true }>(this.client.delete(`tenants/current/members/${userId}`));
  }

  tenantInvitations() {
    return this.json<{ invitations: TenantInvitation[] }>(
      this.client.get("tenants/current/invitations"),
    );
  }

  /** Needs a signed-in tenant admin (cookie session); API keys are refused. */
  inviteTenantMember(input: { email: string; role: TenantRole }) {
    return this.json<TenantInvitation>(
      this.client.post("tenants/current/invitations", { json: input }),
    );
  }

  cancelTenantInvitation(id: string) {
    return this.json<{ deleted: true }>(
      this.client.delete(`tenants/current/invitations/${id}`),
    );
  }

  tenantDomains() {
    return this.json<{ domains: TenantDomain[] }>(this.client.get("tenants/current/domains"));
  }

  addTenantDomain(domain: string) {
    return this.json<TenantDomain>(this.client.post("tenants/current/domains", { json: { domain } }));
  }

  verifyTenantDomain(id: string) {
    return this.json<TenantDomain>(this.client.post(`tenants/current/domains/${id}/verify`));
  }

  removeTenantDomain(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`tenants/current/domains/${id}`));
  }

  tenantProviders() {
    return this.json<{ providers: TenantProvider[] }>(
      this.client.get("tenants/current/email-providers"),
    );
  }

  createTenantProvider(input: CreateTenantProviderInput) {
    return this.json<TenantProvider>(
      this.client.post("tenants/current/email-providers", { json: input }),
    );
  }

  updateTenantProvider(id: string, input: Partial<Omit<CreateTenantProviderInput, "type">>) {
    return this.json<TenantProvider>(
      this.client.patch(`tenants/current/email-providers/${id}`, { json: input }),
    );
  }

  /** Sends one email right away through this provider only (no queue, no fallback). */
  testTenantProvider(id: string, input: TestTenantProviderInput) {
    return this.json<TenantProviderTestResult>(
      this.client.post(`tenants/current/email-providers/${id}/test`, { json: input }),
    );
  }

  removeTenantProvider(id: string) {
    return this.json<{ deleted: true }>(
      this.client.delete(`tenants/current/email-providers/${id}`),
    );
  }

  // ------------------------------------------------------------- AI gateway

  aiModels() {
    return this.json<AiModels>(this.client.get("ai/models"));
  }

  aiProviders() {
    return this.json<{ providers: AiProvider[] }>(this.client.get("ai/providers"));
  }

  createAiProvider(input: CreateAiProviderInput) {
    return this.json<AiProvider>(this.client.post("ai/providers", { json: input }));
  }

  updateAiProvider(id: string, input: Partial<Omit<CreateAiProviderInput, "type">>) {
    return this.json<AiProvider>(this.client.patch(`ai/providers/${id}`, { json: input }));
  }

  removeAiProvider(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`ai/providers/${id}`));
  }

  aiChat(input: AiChatInput) {
    return this.json<AiChatResult>(this.client.post("ai/chat", { json: input, timeout: 180_000 }));
  }

  usageReport(days = 30) {
    return this.json<UsageReport>(this.client.get("usage", { searchParams: { days } }));
  }

  aiStats(days = 7) {
    return this.json<AiStatsReport>(this.client.get("usage/ai", { searchParams: { days } }));
  }

  // -------------------------------------------------------- service gateway

  serviceCatalog() {
    return this.json<{ services: ServicePreset[] }>(this.client.get("services/catalog"));
  }

  serviceAccounts() {
    return this.json<{ accounts: ServiceAccount[] }>(this.client.get("services/accounts"));
  }

  createServiceAccount(input: CreateServiceAccountInput) {
    return this.json<ServiceAccount>(this.client.post("services/accounts", { json: input }));
  }

  updateServiceAccount(id: string, input: UpdateServiceAccountInput) {
    return this.json<ServiceAccount>(this.client.patch(`services/accounts/${id}`, { json: input }));
  }

  removeServiceAccount(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`services/accounts/${id}`));
  }

  /**
   * One call through the service proxy. Any HTTP status resolves (only network
   * errors and timeouts throw), so callers can show upstream failures as-is.
   */
  async callService(input: ServiceCallInput): Promise<ServiceCallResult> {
    const method = input.method.toUpperCase();
    const path = input.path.trim().replace(/^\/+/, "");
    const hasBody = input.body !== undefined && input.body !== "" && method !== "GET" && method !== "HEAD";
    const started = performance.now();
    const response = await this.client(`services/${encodeURIComponent(input.service)}/${path}`, {
      method,
      throwHttpErrors: false,
      retry: 0,
      timeout: 120_000,
      ...(hasBody ? { body: input.body, headers: { "content-type": "application/json" } } : {}),
    });
    const body = await response.text();
    const durationMs = Math.round(performance.now() - started);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const attempts = Number(response.headers.get("x-hub-attempts"));
    return {
      status: response.status,
      statusText: response.statusText,
      headers,
      body,
      account: response.headers.get("x-hub-service-account"),
      attempts: Number.isFinite(attempts) && attempts > 0 ? attempts : null,
      durationMs,
    };
  }

  // -------------------------------------------------------- email templates

  emailTemplates() {
    return this.json<{ templates: EmailTemplate[] }>(this.client.get("templates"));
  }

  /** By id or slug. */
  emailTemplate(idOrSlug: string) {
    return this.json<EmailTemplate>(this.client.get(`templates/${encodeURIComponent(idOrSlug)}`));
  }

  createEmailTemplate(input: EmailTemplateInput) {
    return this.json<EmailTemplate>(this.client.post("templates", { json: input }));
  }

  updateEmailTemplate(id: string, input: Partial<EmailTemplateInput>) {
    return this.json<EmailTemplate>(this.client.patch(`templates/${id}`, { json: input }));
  }

  removeEmailTemplate(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`templates/${id}`));
  }

  duplicateEmailTemplate(id: string) {
    return this.json<EmailTemplate>(this.client.post(`templates/${id}/duplicate`));
  }

  /** Render a stored template; `strict: false` lists missing required variables instead of failing. */
  renderEmailTemplate(idOrSlug: string, input: { variables: Record<string, unknown>; to?: string; strict?: boolean }) {
    return this.json<RenderedTemplate>(
      this.client.post(`templates/${encodeURIComponent(idOrSlug)}/render`, { json: input }),
    );
  }

  /** Render unsaved content (the editor preview). Never fails for missing variables. */
  previewEmailTemplate(input: TemplatePreviewInput, signal?: AbortSignal) {
    return this.json<RenderedTemplate>(this.client.post("templates/preview", { json: input, signal }));
  }

  templateLibrary() {
    return this.json<{ templates: LibraryTemplate[] }>(this.client.get("templates/library"));
  }

  /** Moves a template; null takes it out of any folder. Keeps the version. */
  moveEmailTemplate(id: string, folderId: string | null) {
    return this.json<EmailTemplate>(this.client.patch(`templates/${id}`, { json: { folderId } }));
  }

  templateFolders() {
    return this.json<{ folders: TemplateFolder[] }>(this.client.get("template-folders"));
  }

  createTemplateFolder(name: string) {
    return this.json<TemplateFolder>(this.client.post("template-folders", { json: { name } }));
  }

  renameTemplateFolder(id: string, name: string) {
    return this.json<TemplateFolder>(this.client.patch(`template-folders/${id}`, { json: { name } }));
  }

  /** Deletes the folder; its templates are kept and moved out of any folder. */
  removeTemplateFolder(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`template-folders/${id}`));
  }

  /** Copy a starter template into the tenant; a taken slug gets -2, -3 and so on. */
  copyLibraryTemplate(key: string) {
    return this.json<EmailTemplate>(this.client.post(`templates/library/${encodeURIComponent(key)}`));
  }

  // -------------------------------------------------------------- workflows

  workflows() {
    return this.json<{ workflows: Workflow[] }>(this.client.get("workflows"));
  }

  validateWorkflow(definition: Record<string, unknown>) {
    return this.json<{ ok: boolean; errors: string[]; order: string[] }>(
      this.client.post("workflows/validate", { json: { definition } }),
    );
  }

  createWorkflow(input: WorkflowInput) {
    return this.json<Workflow>(this.client.post("workflows", { json: input }));
  }

  updateWorkflow(id: string, input: Partial<WorkflowInput>) {
    return this.json<Workflow>(this.client.patch(`workflows/${id}`, { json: input }));
  }

  removeWorkflow(id: string) {
    return this.json<{ deleted: true }>(this.client.delete(`workflows/${id}`));
  }

  runWorkflow(id: string, input: Record<string, unknown>, waitMs = 0) {
    return this.json<WorkflowRun>(
      this.client.post(`workflows/${id}/runs`, { json: { input, waitMs }, timeout: waitMs + 20_000 }),
    );
  }

  workflowRuns(workflowId?: string, limit = 50) {
    return this.json<{ runs: WorkflowRun[] }>(
      this.client.get(workflowId ? `workflows/${workflowId}/runs` : "workflows/runs", { searchParams: { limit } }),
    );
  }

  workflowRun(runId: string) {
    return this.json<WorkflowRun>(this.client.get(`workflows/runs/${runId}`));
  }

  cancelWorkflowRun(runId: string) {
    return this.json<{ cancelled: boolean }>(this.client.post(`workflows/runs/${runId}/cancel`));
  }

  // ---------------------------------------------------------------- sign-in

  /** Sign-in settings of the install; platform admins only. */
  authSettings() {
    return this.json<AuthSettingsView>(this.client.get("settings/auth"));
  }

  /** Change only the given fields; refused (400) if no sign-in method would remain. */
  updateAuthSettings(patch: Partial<AuthSettings>) {
    return this.json<AuthSettingsView>(this.client.put("settings/auth", { json: patch }));
  }

  /** Branding set in the dashboard (platform admins, signed in). */
  brandingSettings() {
    return this.json<BrandingSettingsView>(this.client.get("settings/branding"));
  }

  /** Replaces the stored branding; `{}` goes back to branding.json and the defaults. */
  updateBrandingSettings(branding: BrandingOverrides) {
    return this.json<BrandingSettingsView>(this.client.put("settings/branding", { json: branding }));
  }

  /** Public sign-in options (no sign-in needed). */
  authConfig() {
    return this.json<AuthPublicConfig>(this.client.get("auth/config"));
  }

  resendEmailEvent(id: string) {
    return this.json<{ queued: true; sourceEventId: string }>(
      this.client.post(`dashboard/email-events/${id}/resend`),
    );
  }
}

export const api = new ApiClient();
