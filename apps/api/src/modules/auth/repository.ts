import { and, count, desc, eq, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import * as pgSchema from "../../db/schema";
import { logger } from "../../libs/logger";
import { publishTenantEvent } from "../../libs/events";
import type { EmailProviderType } from "../../config/env.shared";
import type { AuthContext, AuthMethod, AuthScope, TenantRole, UserRole } from "./types";

function getTables(): typeof pgSchema {
  return pgSchema;
}

const { apiKeys, users, tenants } = pgSchema;
type DbUser = typeof users.$inferSelect;
type DbApiKey = typeof apiKeys.$inferSelect;
type DbTenant = typeof tenants.$inferSelect;

/** Which rows a dashboard query may see: always one tenant, optionally one user. */
export interface ScopeFilter {
  tenantId: string;
  userId?: string;
}

export interface ApiKeyWithOwner extends DbApiKey {
  user: DbUser;
  tenant: DbTenant;
  /** The key owner's current role in the key's tenant (null if no longer a member). */
  memberRole: TenantRole | null;
}

/**
 * Requests the dashboard makes to read its own data. They are still recorded
 * as usage, but publish no realtime signal: the dashboard refetches these
 * when it gets a usage signal, so signalling them would loop.
 */
function isDashboardRead(path: string): boolean {
  return path === "/api/dashboard" || path.startsWith("/api/dashboard/");
}

export interface UsageEventInput {
  auth?: AuthContext;
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  userAgent?: string | null;
  ip?: string | null;
  errorCode?: string | null;
}

export interface EmailEventInput {
  auth?: AuthContext;
  tenantId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
  requestId?: string | null;
  jobId?: string | null;
  to: string;
  subject: string;
  status: "queued" | "processing" | "sent" | "failed";
  provider?: EmailProviderType | null;
  providerId?: string | null;
  messageId?: string | null;
  error?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * One row per email instead of one per status event. An email records
 * several events (queued, processing, sent, and a failure per provider
 * tried), so counting events overstates everything. Its state is the best
 * outcome reached: sent, else failed, else processing, else queued.
 */
function emailRollup(db: NonNullable<ReturnType<typeof getDatabase>>, filter: SQL | undefined) {
  const { emailEvents } = pgSchema;
  const key = sql<string>`coalesce(${emailEvents.jobId}, ${emailEvents.id}::text)`;
  return db
    .select({
      key: key.as("email_key"),
      status: sql<string>`case
        when bool_or(${emailEvents.status} = 'sent') then 'sent'
        when bool_or(${emailEvents.status} = 'failed') then 'failed'
        when bool_or(${emailEvents.status} = 'processing') then 'processing'
        else 'queued' end`.as("email_status"),
      provider: sql<string>`coalesce(
        (array_agg(cast(${emailEvents.provider} as text) order by ${emailEvents.createdAt} desc)
          filter (where ${emailEvents.provider} is not null))[1],
        'pending')`.as("email_provider"),
      firstAt: sql<Date>`min(${emailEvents.createdAt})`.as("first_at"),
    })
    .from(emailEvents)
    .where(filter)
    .groupBy(key)
    .as("email_rollup");
}

export class AuthRepository {
  static async upsertUser(input: {
    email: string;
    name?: string | null;
    role?: UserRole;
    /** Set the name only when the user is new; never rename an existing account. */
    keepExistingName?: boolean;
  }): Promise<DbUser | null> {
    const db = getDatabase();
    if (!db) return null;
    const { users } = getTables();

    const [user] = await db
      .insert(users)
      .values({
        email: input.email.toLowerCase(),
        name: input.name,
        role: input.role ?? "user",
        lastSeenAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.email,
        set: {
          name: input.keepExistingName ? sql`${users.name}` : (input.name ?? sql`${users.name}`),
          lastSeenAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();

    return user ?? null;
  }

  static async findUserById(id: string): Promise<DbUser | null> {
    const db = getDatabase();
    if (!db) return null;
    const { users } = getTables();
    const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (user) {
      await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, id));
    }
    return user ?? null;
  }

  /**
   * Owner, tenant and membership of a key Better Auth has already verified
   * (hash, enabled, expiry). Revoked keys and disabled owners don't match.
   */
  static async findApiKeyWithOwner(id: string): Promise<ApiKeyWithOwner | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys, users, tenants, tenantMembers } = getTables();

    const [row] = await db
      .select({ apiKey: apiKeys, user: users, tenant: tenants, memberRole: tenantMembers.role })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .innerJoin(tenants, eq(apiKeys.tenantId, tenants.id))
      .leftJoin(
        tenantMembers,
        and(eq(tenantMembers.tenantId, apiKeys.tenantId), eq(tenantMembers.userId, apiKeys.userId)),
      )
      .where(
        and(
          eq(apiKeys.id, id),
          isNull(apiKeys.revokedAt),
          eq(apiKeys.enabled, true),
          eq(users.status, "active"),
        ),
      )
      .limit(1);

    if (!row) return null;
    if (row.apiKey.expiresAt && row.apiKey.expiresAt < new Date()) return null;

    // Better Auth already updated the key's last-used time.
    await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, row.user.id));

    return { ...row.apiKey, user: row.user, tenant: row.tenant, memberRole: row.memberRole };
  }

  static async findApiKeyById(
    id: string,
    tenantId: string,
  ): Promise<(DbApiKey & { user: DbUser }) | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys, users } = getTables();

    const [row] = await db
      .select({ apiKey: apiKeys, user: users })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(and(eq(apiKeys.id, id), eq(apiKeys.tenantId, tenantId)))
      .limit(1);

    return row ? { ...row.apiKey, user: row.user } : null;
  }

  static async createApiKey(input: {
    tenantId: string;
    userId: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
    scopes: AuthScope[];
    expiresAt?: Date | null;
  }): Promise<DbApiKey | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys } = getTables();

    const [apiKey] = await db
      .insert(apiKeys)
      .values({
        tenantId: input.tenantId,
        userId: input.userId,
        name: input.name,
        keyHash: input.keyHash,
        keyPrefix: input.keyPrefix,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
        // Better Auth apikey fields.
        prefix: "hub_",
        enabled: true,
        rateLimitEnabled: false,
        metadata: JSON.stringify({ createdBy: input.userId }),
      })
      .returning();

    return apiKey ?? null;
  }

  static async revokeApiKey(id: string, tenantId: string): Promise<DbApiKey | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys } = getTables();

    const [apiKey] = await db
      .update(apiKeys)
      .set({ revokedAt: new Date(), enabled: false, updatedAt: new Date() })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt)))
      .returning();

    return apiKey ?? null;
  }

  /**
   * Change a key's name, scopes or expiry. Tenant-scoped; a revoked key is
   * never changed (returns null).
   */
  static async updateApiKey(
    id: string,
    tenantId: string,
    patch: { name?: string; scopes?: AuthScope[]; expiresAt?: Date | null },
  ): Promise<DbApiKey | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys } = getTables();

    const [apiKey] = await db
      .update(apiKeys)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt)))
      .returning();

    return apiKey ?? null;
  }

  /** Keys of one tenant (optionally one owner) with their owner. Never selects the hash. */
  static async listTenantApiKeys(scope: ScopeFilter, limit = 500) {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys, users } = getTables();

    return await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
        ownerId: users.id,
        ownerEmail: users.email,
        ownerName: users.name,
      })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(
        and(
          eq(apiKeys.tenantId, scope.tenantId),
          scope.userId ? eq(apiKeys.userId, scope.userId) : undefined,
        ),
      )
      .orderBy(desc(apiKeys.createdAt))
      .limit(limit);
  }

  static async recordAuthEvent(input: {
    tenantId?: string | null;
    userId?: string | null;
    type: "login" | "api_key_created" | "api_key_revoked" | "auth_failed";
    method?: AuthMethod | null;
    requestId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { authEvents } = getTables();

    await db.insert(authEvents).values({
      tenantId: input.tenantId,
      userId: input.userId,
      type: input.type,
      method: input.method,
      requestId: input.requestId,
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: input.metadata ?? {},
    });
  }

  static async recordUsage(input: UsageEventInput): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { apiUsageEvents } = getTables();

    await db.insert(apiUsageEvents).values({
      tenantId: input.auth?.tenant?.id,
      userId: input.auth?.user.id,
      apiKeyId: input.auth?.apiKeyId,
      authMethod: input.auth?.method,
      requestId: input.requestId,
      method: input.method,
      path: input.path,
      statusCode: input.statusCode,
      durationMs: input.durationMs,
      userAgent: input.userAgent,
      ip: input.ip,
      errorCode: input.errorCode,
    });
    if (!isDashboardRead(input.path)) {
      publishTenantEvent({ type: "usage", tenantId: input.auth?.tenant?.id, userId: input.auth?.user.id });
    }
  }

  static async recordLog(input: {
    level: "debug" | "info" | "warn" | "error";
    message: string;
    requestId?: string | null;
    tenantId?: string | null;
    userId?: string | null;
    path?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { appLogs } = getTables();

    await db.insert(appLogs).values({
      level: input.level,
      message: input.message.slice(0, 2000),
      requestId: input.requestId,
      tenantId: input.tenantId,
      userId: input.userId,
      path: input.path,
      metadata: input.metadata ?? {},
    });
    publishTenantEvent({ type: "log", tenantId: input.tenantId, userId: input.userId });
  }

  static async recordEmailEvent(input: EmailEventInput): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { emailEvents } = getTables();

    await db.insert(emailEvents).values({
      tenantId: input.auth?.tenant?.id ?? input.tenantId,
      userId: input.auth?.user.id || input.userId,
      apiKeyId: input.auth?.apiKeyId ?? input.apiKeyId,
      requestId: input.requestId,
      jobId: input.jobId,
      to: input.to,
      subject: input.subject,
      status: input.status,
      provider: input.provider,
      providerId: input.providerId,
      messageId: input.messageId,
      error: input.error,
      metadata: input.metadata ?? {},
    });
    publishTenantEvent({
      type: "email",
      tenantId: input.auth?.tenant?.id ?? input.tenantId,
      userId: input.auth?.user.id || input.userId,
      id: input.jobId,
      status: input.status,
    });
  }

  static async getDashboard(scope: ScopeFilter) {
    const db = getDatabase();
    if (!db) return null;
    const { apiUsageEvents } = getTables();

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usageFilter = usageScope(scope);
    const emailRows = emailRollup(db, emailScope(scope));

    // Two aggregate passes instead of six sequential count queries.
    const [[usageTotals], [emailTotals], recentUsage] = await Promise.all([
      db
        .select({
          requests: count(),
          requests24h: sql<number>`count(*) filter (where ${apiUsageEvents.createdAt} > ${since24h.toISOString()}::timestamptz)`,
          errors24h: sql<number>`count(*) filter (where ${apiUsageEvents.createdAt} > ${since24h.toISOString()}::timestamptz and ${apiUsageEvents.statusCode} >= 400)`,
        })
        .from(apiUsageEvents)
        .where(usageFilter),
      db
        .select({
          emails: count(),
          emails24h: sql<number>`count(*) filter (where ${emailRows.firstAt} > ${since24h.toISOString()}::timestamptz)`,
          failedEmails24h: sql<number>`count(*) filter (where ${emailRows.firstAt} > ${since24h.toISOString()}::timestamptz and ${emailRows.status} = 'failed')`,
        })
        .from(emailRows),
      db
        .select()
        .from(apiUsageEvents)
        .where(usageFilter)
        .orderBy(desc(apiUsageEvents.createdAt))
        .limit(25),
    ]);

    return {
      totals: {
        requests: Number(usageTotals?.requests ?? 0),
        requests24h: Number(usageTotals?.requests24h ?? 0),
        errors24h: Number(usageTotals?.errors24h ?? 0),
        emails: Number(emailTotals?.emails ?? 0),
        emails24h: Number(emailTotals?.emails24h ?? 0),
        failedEmails24h: Number(emailTotals?.failedEmails24h ?? 0),
      },
      recentUsage,
    };
  }

  static async getAnalytics(scope: ScopeFilter) {
    const db = getDatabase();
    if (!db) return null;
    const { apiUsageEvents, emailEvents } = getTables();

    const until = new Date();
    const since = new Date(until.getTime() - 24 * 60 * 60 * 1000);
    const usageFilter = and(usageScope(scope), gt(apiUsageEvents.createdAt, since));
    const emailRows = emailRollup(db, and(emailScope(scope), gt(emailEvents.createdAt, since)));

    const [
      [usageTotals],
      [emailTotals],
      requestsByStatus,
      emailsByStatus,
      emailsByProvider,
      topRoutes,
    ] = await Promise.all([
      // Single pass over usage rows: total / errors / active users / avg latency.
      db
        .select({
          requests: count(),
          errors: sql<number>`count(*) filter (where ${apiUsageEvents.statusCode} >= 400)`,
          activeUsers: sql<number>`count(distinct ${apiUsageEvents.userId})`,
          averageDuration: sql<number>`avg(${apiUsageEvents.durationMs})`,
        })
        .from(apiUsageEvents)
        .where(usageFilter),
      // Single pass over email rows: total / failed.
      db
        .select({
          emails: count(),
          failed: sql<number>`count(*) filter (where ${emailRows.status} = 'failed')`,
        })
        .from(emailRows),
      db
        .select({
          name: sql<string>`cast(${apiUsageEvents.statusCode} as text)`,
          count: count(),
        })
        .from(apiUsageEvents)
        .where(usageFilter)
        .groupBy(apiUsageEvents.statusCode)
        .orderBy(desc(count())),
      db
        .select({ name: emailRows.status, count: count() })
        .from(emailRows)
        .groupBy(emailRows.status)
        .orderBy(desc(count())),
      db
        .select({ name: emailRows.provider, count: count() })
        .from(emailRows)
        .groupBy(emailRows.provider)
        .orderBy(desc(count())),
      db
        .select({
          path: apiUsageEvents.path,
          method: apiUsageEvents.method,
          requests: count(),
          errors: sql<number>`sum(case when ${apiUsageEvents.statusCode} >= 400 then 1 else 0 end)`,
          averageDurationMs: sql<number>`avg(${apiUsageEvents.durationMs})`,
        })
        .from(apiUsageEvents)
        .where(usageFilter)
        .groupBy(apiUsageEvents.path, apiUsageEvents.method)
        .orderBy(desc(count()))
        .limit(8),
    ]);

    const requests = Number(usageTotals?.requests ?? 0);
    const errors = Number(usageTotals?.errors ?? 0);
    const emails = Number(emailTotals?.emails ?? 0);
    const failedEmails = Number(emailTotals?.failed ?? 0);

    return {
      range: { since, until },
      totals: {
        requests,
        errors,
        emails,
        failedEmails,
        activeUsers: Number(usageTotals?.activeUsers ?? 0),
        averageDurationMs: Math.round(Number(usageTotals?.averageDuration ?? 0)),
        failureRate: requests > 0 ? Number((errors / requests).toFixed(4)) : 0,
      },
      requestsByStatus: requestsByStatus.map((bucket) => ({
        name: bucket.name,
        count: bucket.count,
      })),
      emailsByStatus: emailsByStatus.map((bucket) => ({
        name: bucket.name,
        count: bucket.count,
      })),
      emailsByProvider: emailsByProvider.map((bucket) => ({
        name: bucket.name,
        count: bucket.count,
      })),
      topRoutes: topRoutes.map((route) => ({
        path: route.path,
        method: route.method,
        requests: route.requests,
        errors: Number(route.errors ?? 0),
        averageDurationMs: Math.round(Number(route.averageDurationMs ?? 0)),
      })),
    };
  }

  static async listUsage(scope: ScopeFilter, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { apiUsageEvents } = getTables();

    return await db
      .select()
      .from(apiUsageEvents)
      .where(usageScope(scope))
      .orderBy(desc(apiUsageEvents.createdAt))
      .limit(limit);
  }

  static async listLogs(scope: ScopeFilter, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { appLogs } = getTables();

    return await db
      .select()
      .from(appLogs)
      .where(
        and(
          eq(appLogs.tenantId, scope.tenantId),
          scope.userId ? eq(appLogs.userId, scope.userId) : undefined,
        ),
      )
      .orderBy(desc(appLogs.createdAt))
      .limit(limit);
  }

  static async listEmailEvents(scope: ScopeFilter, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { emailEvents } = getTables();

    return await db
      .select()
      .from(emailEvents)
      .where(emailScope(scope))
      .orderBy(desc(emailEvents.createdAt))
      .limit(limit);
  }

  static async findEmailEventById(id: string, scope: ScopeFilter) {
    const db = getDatabase();
    if (!db) return null;
    const { emailEvents } = getTables();

    const [event] = await db
      .select()
      .from(emailEvents)
      .where(and(eq(emailEvents.id, id), emailScope(scope)))
      .limit(1);

    return event ?? null;
  }

  /** Members of a tenant with their activity counts inside that tenant. */
  static async listTenantUsers(tenantId: string, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { apiKeys, apiUsageEvents, emailEvents, tenantMembers, users } = getTables();

    const rows = await db
      .select({ user: users, tenantRole: tenantMembers.role })
      .from(tenantMembers)
      .innerJoin(users, eq(tenantMembers.userId, users.id))
      .where(eq(tenantMembers.tenantId, tenantId))
      .orderBy(desc(users.createdAt))
      .limit(limit);
    if (rows.length === 0) return [];

    const userIds = rows.map((row) => row.user.id);
    // One grouped query per table instead of three queries per user.
    const [keyCounts, requestCounts, emailCounts] = await Promise.all([
      db
        .select({ userId: apiKeys.userId, count: count() })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.tenantId, tenantId),
            isNull(apiKeys.revokedAt),
            inArray(apiKeys.userId, userIds),
          ),
        )
        .groupBy(apiKeys.userId),
      db
        .select({ userId: apiUsageEvents.userId, count: count() })
        .from(apiUsageEvents)
        .where(and(eq(apiUsageEvents.tenantId, tenantId), inArray(apiUsageEvents.userId, userIds)))
        .groupBy(apiUsageEvents.userId),
      db
        .select({ userId: emailEvents.userId, count: count() })
        .from(emailEvents)
        .where(and(eq(emailEvents.tenantId, tenantId), inArray(emailEvents.userId, userIds)))
        .groupBy(emailEvents.userId),
    ]);
    const toMap = (list: Array<{ userId: string | null; count: number }>) =>
      new Map(list.map((row) => [row.userId, Number(row.count)]));
    const keys = toMap(keyCounts);
    const requests = toMap(requestCounts);
    const emails = toMap(emailCounts);

    return rows.map(({ user, tenantRole }) => ({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tenantRole,
      status: user.status,
      apiKeyCount: keys.get(user.id) ?? 0,
      requestCount: requests.get(user.id) ?? 0,
      emailCount: emails.get(user.id) ?? 0,
      lastSeenAt: user.lastSeenAt,
      createdAt: user.createdAt,
    }));
  }

  static async listApiKeys(tenantId: string, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { apiKeys, users } = getTables();

    return await db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        userEmail: users.email,
        userName: users.name,
        userRole: users.role,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(eq(apiKeys.tenantId, tenantId))
      .orderBy(desc(apiKeys.createdAt))
      .limit(limit);
  }

  static async safe<T>(operation: Promise<T>, fallback: T): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      // A cancelled query (postgres 57014) means the client went away or the
      // statement timed out — not a database outage. Log it quietly so it
      // doesn't masquerade as a real failure in the error stream.
      if (isQueryCancelled(error)) {
        logger.debug({ err: error }, "Database query cancelled");
      } else {
        logger.error({ err: error }, "Database operation failed");
      }
      return fallback;
    }
  }
}

function usageScope(scope: ScopeFilter) {
  const { apiUsageEvents } = pgSchema;
  return and(
    eq(apiUsageEvents.tenantId, scope.tenantId),
    scope.userId ? eq(apiUsageEvents.userId, scope.userId) : undefined,
  );
}

function emailScope(scope: ScopeFilter) {
  const { emailEvents } = pgSchema;
  return and(
    eq(emailEvents.tenantId, scope.tenantId),
    scope.userId ? eq(emailEvents.userId, scope.userId) : undefined,
  );
}

/** Postgres `query_canceled` — statement timeout or aborted client request. */
function isQueryCancelled(error: unknown): boolean {
  const code = extractPgCode(error);
  return code === "57014";
}

function extractPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string") return record.code;
  return extractPgCode(record.cause);
}
