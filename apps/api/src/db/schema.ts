import { relations, sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  primaryKey,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["admin", "manager", "user", "service"]);
export const userStatus = pgEnum("user_status", ["active", "disabled"]);
// "sso_header" is kept for events recorded before Better Auth replaced header SSO.
export const authMethod = pgEnum("auth_method", ["service_key", "api_key", "sso_header", "session"]);
export const authEventType = pgEnum("auth_event_type", [
  "login",
  "api_key_created",
  "api_key_revoked",
  "auth_failed",
]);
export const logLevel = pgEnum("log_level", ["debug", "info", "warn", "error"]);
export const emailEventStatus = pgEnum("email_event_status", [
  "queued",
  "processing",
  "sent",
  "failed",
]);
// Platform providers plus the tenant-only HTTPS API types (see EmailProviderTypeSchema).
export const emailProvider = pgEnum("email_provider", ["smtp", "zoho", "resend", "ses", "acs"]);
export const tenantStatus = pgEnum("tenant_status", ["active", "suspended"]);
export const tenantRole = pgEnum("tenant_role", ["owner", "admin", "member"]);
export const domainStatus = pgEnum("domain_status", ["pending", "verified"]);
export const aiProvider = pgEnum("ai_provider", ["anthropic", "openai", "gemini"]);
export const usageKind = pgEnum("usage_kind", ["email", "ai", "task", "workflow", "service"]);
export const workflowRunStatus = pgEnum("workflow_run_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

/** Well-known id of the tenant that owns all pre-multi-tenant data. */
export const DEFAULT_TENANT_ID = "00000000-0000-4000-8000-000000000001";

export interface TenantSettings {
  /** Requests per minute across all API keys of the tenant. */
  requestsPerMinute?: number;
  /** Emails accepted per minute for the tenant. */
  emailsPerMinute?: number;
  /** Fall back to the platform (env-configured) providers when the tenant has none. */
  allowPlatformProviders?: boolean;
  /** Require the From address to use one of the tenant's verified domains. */
  enforceVerifiedDomains?: boolean;
  /** Allow per-request ad-hoc SMTP credentials in POST /emails/send. */
  allowAdhocSmtp?: boolean;
  /** Fall back to the platform (env-configured) AI providers when the tenant has none. */
  allowPlatformAi?: boolean;
  /** AI requests (gateway calls and workflow LLM steps) per minute. */
  aiRequestsPerMinute?: number;
  /** Input + output tokens per rolling 24h window; 0 = unlimited. */
  aiTokensPerDay?: number;
  /** Calls through the service gateway (/api/services/...) per minute. */
  serviceRequestsPerMinute?: number;
}

export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: tenantStatus("status").notNull().default("active"),
    settings: jsonb("settings").$type<TenantSettings>().notNull().default({}),
    /** Better Auth organization fields. */
    logo: text("logo"),
    metadata: text("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    slugIdx: uniqueIndex("tenants_slug_idx").on(table.slug),
  }),
);

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    email: text("email").notNull(),
    name: text("name"),
    /** Better Auth user fields. */
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    /** Set by Better Auth's two-factor plugin once the user has confirmed an authenticator app. */
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    role: userRole("role").notNull().default("user"),
    status: userStatus("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (table) => ({
    emailIdx: uniqueIndex("users_email_idx").on(table.email),
    roleIdx: index("users_role_idx").on(table.role),
  }),
);

export const tenantMembers = pgTable(
  "tenant_members",
  {
    /** Better Auth member id; the (tenant, user) pair stays the primary key. */
    id: uuid("id").defaultRandom().$defaultFn(() => crypto.randomUUID()).notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: tenantRole("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.tenantId, table.userId] }),
    idIdx: uniqueIndex("tenant_members_id_idx").on(table.id),
    userIdx: index("tenant_members_user_idx").on(table.userId),
  }),
);

export const tenantDomains = pgTable(
  "tenant_domains",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    status: domainStatus("status").notNull().default("pending"),
    verificationToken: text("verification_token").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Only one tenant can hold a verified domain. Pending claims don't block
    // anyone: the tenant that proves DNS ownership first wins.
    verifiedDomainIdx: uniqueIndex("tenant_domains_verified_domain_idx")
      .on(table.domain)
      .where(sql`${table.status} = 'verified'`),
    tenantDomainIdx: uniqueIndex("tenant_domains_tenant_domain_idx").on(table.tenantId, table.domain),
    tenantIdx: index("tenant_domains_tenant_idx").on(table.tenantId),
  }),
);

export interface TenantProviderConfig {
  /** SMTP and Zoho. */
  host?: string;
  port?: number;
  user?: string;
  /** SMTP and Zoho TLS mode; missing means "auto". */
  tls?: "auto" | "starttls" | "implicit";
  /** Resend endpoint override, or the ACS resource endpoint. */
  endpoint?: string;
  /** Amazon SES. The host is derived from the region. */
  region?: string;
  accessKeyId?: string;
  configurationSet?: string;
  defaultFrom?: string;
}

export const tenantEmailProviders = pgTable(
  "tenant_email_providers",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: emailProvider("type").notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config").$type<TenantProviderConfig>().notNull().default({}),
    /** AES-256-GCM encrypted SMTP password or API key (see libs/secrets). */
    secretCiphertext: text("secret_ciphertext").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantPriorityIdx: index("tenant_email_providers_tenant_priority_idx").on(
      table.tenantId,
      table.priority,
    ),
    tenantNameIdx: uniqueIndex("tenant_email_providers_tenant_name_idx").on(
      table.tenantId,
      table.name,
    ),
  }),
);

export interface TenantAiProviderConfig {
  /** Override the API base URL (proxies, OpenAI-compatible servers). */
  baseUrl?: string;
  /** Models this provider may serve; empty means any. */
  models?: string[];
  /** Model used when a request names this provider but no model. */
  defaultModel?: string;
  /** Optional prices (USD per million tokens) so usage records carry a cost. */
  pricing?: Record<string, { inputPerMTok: number; outputPerMTok: number }>;
}

export const tenantAiProviders = pgTable(
  "tenant_ai_providers",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: aiProvider("type").notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config").$type<TenantAiProviderConfig>().notNull().default({}),
    /** AES-256-GCM encrypted API key (see libs/secrets). */
    secretCiphertext: text("secret_ciphertext").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantPriorityIdx: index("tenant_ai_providers_tenant_priority_idx").on(
      table.tenantId,
      table.priority,
    ),
    tenantNameIdx: uniqueIndex("tenant_ai_providers_tenant_name_idx").on(table.tenantId, table.name),
  }),
);

export interface TenantServiceAccountConfig {
  /** API base URL; required when the service has no preset. */
  baseUrl?: string;
  /** How the key is sent: Authorization bearer, a named header, a query parameter, or HTTP basic. */
  authType?: "bearer" | "header" | "query" | "basic";
  /** Header or query parameter name for "header" and "query". */
  authName?: string;
}

/** An account for an outside API (Firecrawl, Tavily, a custom service...). */
export const tenantServiceAccounts = pgTable(
  "tenant_service_accounts",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Slug in the proxy path: /api/services/<service>/... */
    service: text("service").notNull(),
    name: text("name").notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    config: jsonb("config").$type<TenantServiceAccountConfig>().notNull().default({}),
    /** AES-256-GCM encrypted API key (see libs/secrets). */
    secretCiphertext: text("secret_ciphertext").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantServiceIdx: index("tenant_service_accounts_tenant_service_idx").on(
      table.tenantId,
      table.service,
      table.priority,
    ),
    tenantNameIdx: uniqueIndex("tenant_service_accounts_tenant_name_idx").on(table.tenantId, table.name),
  }),
);

/** Better Auth two-factor (TOTP) secrets and backup codes, one row per user. */
export const authTwoFactors = pgTable(
  "auth_two_factors",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => ({
    userIdx: uniqueIndex("auth_two_factors_user_idx").on(table.userId),
    secretIdx: index("auth_two_factors_secret_idx").on(table.secret),
  }),
);

/** Settings that apply to the whole install, edited by platform admins. One row per area. */
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$defaultFn(() => new Date())
    .notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});

/** One metered unit of work, for every channel: an email, an AI call, a task, a workflow run. */
export const usageRecords = pgTable(
  "usage_records",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    kind: usageKind("kind").notNull(),
    provider: text("provider"),
    model: text("model"),
    units: integer("units").notNull().default(1),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Cost in micro-USD, when the provider has pricing configured. */
    costMicros: integer("cost_micros"),
    success: boolean("success").notNull().default(true),
    durationMs: integer("duration_ms"),
    requestId: text("request_id"),
    /** Job id, workflow run id, or another reference for the unit. */
    refId: text("ref_id"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantKindCreatedIdx: index("usage_records_tenant_kind_created_idx").on(
      table.tenantId,
      table.kind,
      table.createdAt,
    ),
    createdIdx: index("usage_records_created_idx").on(table.createdAt),
  }),
);

export interface WorkflowSchedule {
  cron: string;
  timezone?: string;
  /** Input every scheduled run starts with. */
  input?: Record<string, unknown>;
}

export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** Validated WorkflowDefinition (see modules/workflows/definition). */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    schedule: jsonb("schedule").$type<WorkflowSchedule | null>(),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantNameIdx: uniqueIndex("workflows_tenant_name_idx").on(table.tenantId, table.name),
  }),
);

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    workflowVersion: integer("workflow_version").notNull(),
    /** Snapshot of the definition the run executes; later edits don't change it. */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    status: workflowRunStatus("status").notNull().default("queued"),
    trigger: text("trigger").notNull().default("api"),
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    /** Per-step state keyed by step id. */
    steps: jsonb("steps").$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb("output").$type<unknown>(),
    error: text("error"),
    requestId: text("request_id"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantCreatedIdx: index("workflow_runs_tenant_created_idx").on(table.tenantId, table.createdAt),
    workflowCreatedIdx: index("workflow_runs_workflow_created_idx").on(
      table.workflowId,
      table.createdAt,
    ),
  }),
);

/** A variable an email template declares (see modules/templates). */
export interface EmailTemplateVariable {
  name: string;
  description?: string;
  required: boolean;
  sample?: string;
}

/** Folders that group a tenant's email templates. One level, no nesting. */
export const emailTemplateFolders = pgTable(
  "email_template_folders",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantNameIdx: uniqueIndex("email_template_folders_tenant_name_idx").on(table.tenantId, table.name),
  }),
);

export const emailTemplates = pgTable(
  "email_templates",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Null: not in a folder. Deleting the folder moves its templates out. */
    folderId: uuid("folder_id").references(() => emailTemplateFolders.id, { onDelete: "set null" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    /** Plain-text version; null means it is derived from the HTML when rendering. */
    text: text("text"),
    variables: jsonb("variables").$type<EmailTemplateVariable[]>().notNull().default([]),
    /** Incremented on every update. */
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => ({
    tenantSlugIdx: uniqueIndex("email_templates_tenant_slug_idx").on(table.tenantId, table.slug),
    folderIdx: index("email_templates_folder_idx").on(table.folderId),
  }),
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Key creator. Nullable only because Better Auth's own insert path never sets it; the hub always does. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** First characters of the key, shown in the UI (Better Auth `start`). */
    keyPrefix: text("key_prefix").notNull(),
    /** SHA-256 of the key, base64url without padding (Better Auth `key`). */
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Remaining Better Auth apikey fields.
    configId: text("config_id").notNull().default("default"),
    prefix: text("prefix"),
    enabled: boolean("enabled").notNull().default(true),
    rateLimitEnabled: boolean("rate_limit_enabled").notNull().default(false),
    rateLimitTimeWindow: integer("rate_limit_time_window"),
    rateLimitMax: integer("rate_limit_max"),
    requestCount: integer("request_count").notNull().default(0),
    remaining: integer("remaining"),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: timestamp("last_refill_at", { withTimezone: true }),
    permissions: text("permissions"),
    metadata: text("metadata"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    hashIdx: uniqueIndex("api_keys_hash_idx").on(table.keyHash),
    userIdx: index("api_keys_user_idx").on(table.userId),
    tenantIdx: index("api_keys_tenant_idx").on(table.tenantId),
  }),
);

export const apiUsageEvents = pgTable(
  "api_usage_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    authMethod: authMethod("auth_method"),
    requestId: text("request_id").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    statusCode: integer("status_code").notNull(),
    durationMs: integer("duration_ms").notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userCreatedIdx: index("api_usage_events_user_created_idx").on(table.userId, table.createdAt),
    pathCreatedIdx: index("api_usage_events_path_created_idx").on(table.path, table.createdAt),
    // Supports the all-scope analytics window (filter is `created_at > since`
    // with no user/path predicate) — avoids a full table scan.
    createdIdx: index("api_usage_events_created_idx").on(table.createdAt),
    tenantCreatedIdx: index("api_usage_events_tenant_created_idx").on(table.tenantId, table.createdAt),
  }),
);

export const authEvents = pgTable(
  "auth_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    type: authEventType("type").notNull(),
    method: authMethod("method"),
    requestId: text("request_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userCreatedIdx: index("auth_events_user_created_idx").on(table.userId, table.createdAt),
    typeCreatedIdx: index("auth_events_type_created_idx").on(table.type, table.createdAt),
    tenantCreatedIdx: index("auth_events_tenant_created_idx").on(table.tenantId, table.createdAt),
  }),
);

export const appLogs = pgTable(
  "app_logs",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    level: logLevel("level").notNull(),
    message: text("message").notNull(),
    requestId: text("request_id"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    path: text("path"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    createdIdx: index("app_logs_created_idx").on(table.createdAt),
    userCreatedIdx: index("app_logs_user_created_idx").on(table.userId, table.createdAt),
    tenantCreatedIdx: index("app_logs_tenant_created_idx").on(table.tenantId, table.createdAt),
  }),
);

export const emailEvents = pgTable(
  "email_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    requestId: text("request_id"),
    jobId: text("job_id"),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    status: emailEventStatus("status").notNull(),
    provider: emailProvider("provider"),
    /** Tenant provider used, when the send went through a tenant-owned provider. */
    providerId: uuid("provider_id").references(() => tenantEmailProviders.id, {
      onDelete: "set null",
    }),
    messageId: text("message_id"),
    error: text("error"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userCreatedIdx: index("email_events_user_created_idx").on(table.userId, table.createdAt),
    apiKeyCreatedIdx: index("email_events_api_key_created_idx").on(table.apiKeyId, table.createdAt),
    statusCreatedIdx: index("email_events_status_created_idx").on(table.status, table.createdAt),
    // All-scope analytics window (`created_at > since`, no user predicate).
    createdIdx: index("email_events_created_idx").on(table.createdAt),
    tenantCreatedIdx: index("email_events_tenant_created_idx").on(table.tenantId, table.createdAt),
  }),
);

export const tenantsRelations = relations(tenants, ({ many }) => ({
  members: many(tenantMembers),
  domains: many(tenantDomains),
  emailProviders: many(tenantEmailProviders),
  apiKeys: many(apiKeys),
}));

export const tenantMembersRelations = relations(tenantMembers, ({ one }) => ({
  tenant: one(tenants, { fields: [tenantMembers.tenantId], references: [tenants.id] }),
  user: one(users, { fields: [tenantMembers.userId], references: [users.id] }),
}));

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(tenantMembers),
  apiKeys: many(apiKeys),
  usageEvents: many(apiUsageEvents),
  authEvents: many(authEvents),
  logs: many(appLogs),
  emailEvents: many(emailEvents),
}));

// ------------------------------------------------------------- Better Auth

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").defaultRandom().$defaultFn(() => crypto.randomUUID()).primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeOrganizationId: uuid("active_organization_id").references(() => tenants.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tokenIdx: uniqueIndex("auth_sessions_token_idx").on(table.token),
    userIdx: index("auth_sessions_user_idx").on(table.userId),
  }),
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: uuid("id").defaultRandom().$defaultFn(() => crypto.randomUUID()).primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    /** Password hash for the "credential" provider. */
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userIdx: index("auth_accounts_user_idx").on(table.userId),
    providerAccountIdx: uniqueIndex("auth_accounts_provider_account_idx").on(table.providerId, table.accountId),
  }),
);

export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: uuid("id").defaultRandom().$defaultFn(() => crypto.randomUUID()).primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    identifierIdx: index("auth_verifications_identifier_idx").on(table.identifier),
  }),
);

export const tenantInvitations = pgTable(
  "tenant_invitations",
  {
    id: uuid("id").defaultRandom().$defaultFn(() => crypto.randomUUID()).primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: tenantRole("role").notNull().default("member"),
    status: text("status").notNull().default("pending"),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    tenantIdx: index("tenant_invitations_tenant_idx").on(table.tenantId),
    emailIdx: index("tenant_invitations_email_idx").on(table.email),
  }),
);

export const apiKeysRelations = relations(apiKeys, ({ one, many }) => ({
  user: one(users, { fields: [apiKeys.userId], references: [users.id] }),
  tenant: one(tenants, { fields: [apiKeys.tenantId], references: [tenants.id] }),
  usageEvents: many(apiUsageEvents),
  emailEvents: many(emailEvents),
}));

export const schema = {
  tenants,
  tenantMembers,
  tenantDomains,
  tenantEmailProviders,
  tenantAiProviders,
  tenantServiceAccounts,
  authTwoFactors,
  platformSettings,
  usageRecords,
  workflows,
  workflowRuns,
  emailTemplates,
  emailTemplateFolders,
  users,
  apiKeys,
  authSessions,
  authAccounts,
  authVerifications,
  tenantInvitations,
  apiUsageEvents,
  authEvents,
  appLogs,
  emailEvents,
  userRole,
  userStatus,
  authMethod,
  authEventType,
  logLevel,
  emailEventStatus,
  emailProvider,
  tenantStatus,
  tenantRole,
  domainStatus,
  aiProvider,
  usageKind,
  workflowRunStatus,
};
