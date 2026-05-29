import { relations } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    email: text("email").notNull(),
    name: text("name"),
    role: text("role", { enum: ["admin", "manager", "user", "service"] as const })
      .notNull()
      .default("user"),
    status: text("status", { enum: ["active", "disabled"] as const })
      .notNull()
      .default("active"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
  },
  (table) => ({
    emailIdx: uniqueIndex("users_email_idx").on(table.email),
    roleIdx: index("users_role_idx").on(table.role),
  }),
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: text("scopes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .$defaultFn(() => []),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
  },
  (table) => ({
    hashIdx: uniqueIndex("api_keys_hash_idx").on(table.keyHash),
    userIdx: index("api_keys_user_idx").on(table.userId),
  }),
);

export const apiUsageEvents = sqliteTable(
  "api_usage_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: text("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    authMethod: text("auth_method", {
      enum: ["service_key", "api_key", "sso_header"] as const,
    }),
    requestId: text("request_id").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    statusCode: integer("status_code").notNull(),
    durationMs: integer("duration_ms").notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    errorCode: text("error_code"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({
    userCreatedIdx: index("api_usage_events_user_created_idx").on(table.userId, table.createdAt),
    pathCreatedIdx: index("api_usage_events_path_created_idx").on(table.path, table.createdAt),
  }),
);

export const authEvents = sqliteTable(
  "auth_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type", {
      enum: ["login", "api_key_created", "api_key_revoked", "auth_failed"] as const,
    }).notNull(),
    method: text("method", { enum: ["service_key", "api_key", "sso_header"] as const }),
    requestId: text("request_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    metadata: text("metadata", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({
    userCreatedIdx: index("auth_events_user_created_idx").on(table.userId, table.createdAt),
    typeCreatedIdx: index("auth_events_type_created_idx").on(table.type, table.createdAt),
  }),
);

export const appLogs = sqliteTable(
  "app_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    level: text("level", { enum: ["debug", "info", "warn", "error"] as const }).notNull(),
    message: text("message").notNull(),
    requestId: text("request_id"),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    path: text("path"),
    metadata: text("metadata", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({
    createdIdx: index("app_logs_created_idx").on(table.createdAt),
    userCreatedIdx: index("app_logs_user_created_idx").on(table.userId, table.createdAt),
  }),
);

export const emailEvents = sqliteTable(
  "email_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: text("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    requestId: text("request_id"),
    jobId: text("job_id"),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    status: text("status", {
      enum: ["queued", "processing", "sent", "failed"] as const,
    }).notNull(),
    provider: text("provider", { enum: ["smtp", "zoho", "resend"] as const }),
    messageId: text("message_id"),
    error: text("error"),
    metadata: text("metadata", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({
    userCreatedIdx: index("email_events_user_created_idx").on(table.userId, table.createdAt),
    apiKeyCreatedIdx: index("email_events_api_key_created_idx").on(table.apiKeyId, table.createdAt),
    statusCreatedIdx: index("email_events_status_created_idx").on(table.status, table.createdAt),
  }),
);

export const usersRelations = relations(users, ({ many }) => ({
  apiKeys: many(apiKeys),
  usageEvents: many(apiUsageEvents),
  authEvents: many(authEvents),
  logs: many(appLogs),
  emailEvents: many(emailEvents),
}));

export const apiKeysRelations = relations(apiKeys, ({ one, many }) => ({
  user: one(users, { fields: [apiKeys.userId], references: [users.id] }),
  usageEvents: many(apiUsageEvents),
  emailEvents: many(emailEvents),
}));

export const schema = {
  users,
  apiKeys,
  apiUsageEvents,
  authEvents,
  appLogs,
  emailEvents,
};
