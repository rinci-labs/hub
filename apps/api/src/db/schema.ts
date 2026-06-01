import { relations } from "drizzle-orm";
import {
  index,
  integer,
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
export const authMethod = pgEnum("auth_method", ["service_key", "api_key", "sso_header"]);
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
export const emailProvider = pgEnum("email_provider", ["smtp", "zoho", "resend"]);

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    email: text("email").notNull(),
    name: text("name"),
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

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .$defaultFn(() => new Date())
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    hashIdx: uniqueIndex("api_keys_hash_idx").on(table.keyHash),
    userIdx: index("api_keys_user_idx").on(table.userId),
  }),
);

export const apiUsageEvents = pgTable(
  "api_usage_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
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
  }),
);

export const authEvents = pgTable(
  "auth_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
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
  }),
);

export const appLogs = pgTable(
  "app_logs",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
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
  }),
);

export const emailEvents = pgTable(
  "email_events",
  {
    id: uuid("id")
      .defaultRandom()
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    requestId: text("request_id"),
    jobId: text("job_id"),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    status: emailEventStatus("status").notNull(),
    provider: emailProvider("provider"),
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
  userRole,
  userStatus,
  authMethod,
  authEventType,
  logLevel,
  emailEventStatus,
  emailProvider,
};
