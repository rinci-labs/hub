import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import * as pgSchema from "../../db/schema";
import { logger } from "../../libs/logger";
import type { AuthContext, AuthMethod, AuthScope, UserRole } from "./types";

function getTables(): typeof pgSchema {
  return pgSchema;
}

const { apiKeys, users } = pgSchema;
type DbUser = typeof users.$inferSelect;
type DbApiKey = typeof apiKeys.$inferSelect;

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
  userId?: string | null;
  apiKeyId?: string | null;
  requestId?: string | null;
  jobId?: string | null;
  to: string;
  subject: string;
  status: "queued" | "processing" | "sent" | "failed";
  provider?: "smtp" | "zoho" | "resend" | null;
  messageId?: string | null;
  error?: string | null;
  metadata?: Record<string, unknown>;
}

export class AuthRepository {
  static async upsertUser(input: {
    email: string;
    name?: string | null;
    role?: UserRole;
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
          name: input.name ?? sql`${users.name}`,
          lastSeenAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();

    return user ?? null;
  }

  static async findApiKeyByHash(keyHash: string): Promise<(DbApiKey & { user: DbUser }) | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys, users } = getTables();

    const [row] = await db
      .select({ apiKey: apiKeys, user: users })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(
        and(
          eq(apiKeys.keyHash, keyHash),
          isNull(apiKeys.revokedAt),
          eq(users.status, "active"),
        ),
      )
      .limit(1);

    if (!row) return null;
    if (row.apiKey.expiresAt && row.apiKey.expiresAt < new Date()) return null;

    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.apiKey.id));
    await db.update(users).set({ lastSeenAt: new Date() }).where(eq(users.id, row.user.id));

    return { ...row.apiKey, user: row.user };
  }

  static async findApiKeyById(id: string): Promise<(DbApiKey & { user: DbUser }) | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys, users } = getTables();

    const [row] = await db
      .select({ apiKey: apiKeys, user: users })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(eq(apiKeys.id, id))
      .limit(1);

    return row ? { ...row.apiKey, user: row.user } : null;
  }

  static async createApiKey(input: {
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
        userId: input.userId,
        name: input.name,
        keyHash: input.keyHash,
        keyPrefix: input.keyPrefix,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
      })
      .returning();

    return apiKey ?? null;
  }

  static async revokeApiKey(id: string): Promise<DbApiKey | null> {
    const db = getDatabase();
    if (!db) return null;
    const { apiKeys } = getTables();

    const [apiKey] = await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
      .returning();

    return apiKey ?? null;
  }

  static async recordAuthEvent(input: {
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
  }

  static async recordLog(input: {
    level: "debug" | "info" | "warn" | "error";
    message: string;
    requestId?: string | null;
    userId?: string | null;
    path?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { appLogs } = getTables();

    await db.insert(appLogs).values({
      level: input.level,
      message: input.message,
      requestId: input.requestId,
      userId: input.userId,
      path: input.path,
      metadata: input.metadata ?? {},
    });
  }

  static async recordEmailEvent(input: EmailEventInput): Promise<void> {
    const db = getDatabase();
    if (!db) return;
    const { emailEvents } = getTables();

    await db.insert(emailEvents).values({
      userId: input.auth?.user.id ?? input.userId,
      apiKeyId: input.auth?.apiKeyId ?? input.apiKeyId,
      requestId: input.requestId,
      jobId: input.jobId,
      to: input.to,
      subject: input.subject,
      status: input.status,
      provider: input.provider,
      messageId: input.messageId,
      error: input.error,
      metadata: input.metadata ?? {},
    });
  }

  static async getDashboard(userId?: string) {
    const db = getDatabase();
    if (!db) return null;
    const { apiUsageEvents, emailEvents } = getTables();

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usageFilter = userId ? eq(apiUsageEvents.userId, userId) : undefined;
    const usage24hFilter = userId
      ? and(eq(apiUsageEvents.userId, userId), gt(apiUsageEvents.createdAt, since24h))
      : gt(apiUsageEvents.createdAt, since24h);
    const emailFilter = userId ? eq(emailEvents.userId, userId) : undefined;
    const email24hFilter = userId
      ? and(eq(emailEvents.userId, userId), gt(emailEvents.createdAt, since24h))
      : gt(emailEvents.createdAt, since24h);

    const [totalRequests] = await db
      .select({ count: count() })
      .from(apiUsageEvents)
      .where(usageFilter);
    const [requests24h] = await db
      .select({ count: count() })
      .from(apiUsageEvents)
      .where(usage24hFilter);
    const [errors24h] = await db
      .select({ count: count() })
      .from(apiUsageEvents)
      .where(and(usage24hFilter, sql`${apiUsageEvents.statusCode} >= 400`));
    const [totalEmails] = await db
      .select({ count: count() })
      .from(emailEvents)
      .where(emailFilter);
    const [emails24h] = await db
      .select({ count: count() })
      .from(emailEvents)
      .where(email24hFilter);
    const [failedEmails24h] = await db
      .select({ count: count() })
      .from(emailEvents)
      .where(and(email24hFilter, eq(emailEvents.status, "failed")));

    const recentUsage = await db
      .select()
      .from(apiUsageEvents)
      .where(usageFilter)
      .orderBy(desc(apiUsageEvents.createdAt))
      .limit(25);

    return {
      totals: {
        requests: totalRequests?.count ?? 0,
        requests24h: requests24h?.count ?? 0,
        errors24h: errors24h?.count ?? 0,
        emails: totalEmails?.count ?? 0,
        emails24h: emails24h?.count ?? 0,
        failedEmails24h: failedEmails24h?.count ?? 0,
      },
      recentUsage,
    };
  }

  static async getAnalytics(userId?: string) {
    const db = getDatabase();
    if (!db) return null;
    const { apiUsageEvents, emailEvents } = getTables();

    const until = new Date();
    const since = new Date(until.getTime() - 24 * 60 * 60 * 1000);
    const usageFilter = userId
      ? and(eq(apiUsageEvents.userId, userId), gt(apiUsageEvents.createdAt, since))
      : gt(apiUsageEvents.createdAt, since);
    const emailFilter = userId
      ? and(eq(emailEvents.userId, userId), gt(emailEvents.createdAt, since))
      : gt(emailEvents.createdAt, since);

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
          failed: sql<number>`count(*) filter (where ${emailEvents.status} = 'failed')`,
        })
        .from(emailEvents)
        .where(emailFilter),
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
        .select({
          name: emailEvents.status,
          count: count(),
        })
        .from(emailEvents)
        .where(emailFilter)
        .groupBy(emailEvents.status)
        .orderBy(desc(count())),
      db
        .select({
          name: sql<string>`coalesce(cast(${emailEvents.provider} as text), 'pending')`,
          count: count(),
        })
        .from(emailEvents)
        .where(emailFilter)
        .groupBy(emailEvents.provider)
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

  static async listUsage(userId: string | undefined, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { apiUsageEvents } = getTables();

    return await db
      .select()
      .from(apiUsageEvents)
      .where(userId ? eq(apiUsageEvents.userId, userId) : undefined)
      .orderBy(desc(apiUsageEvents.createdAt))
      .limit(limit);
  }

  static async listLogs(userId: string | undefined, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { appLogs } = getTables();

    return await db
      .select()
      .from(appLogs)
      .where(userId ? eq(appLogs.userId, userId) : undefined)
      .orderBy(desc(appLogs.createdAt))
      .limit(limit);
  }

  static async listEmailEvents(userId: string | undefined, limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { emailEvents } = getTables();

    return await db
      .select()
      .from(emailEvents)
      .where(userId ? eq(emailEvents.userId, userId) : undefined)
      .orderBy(desc(emailEvents.createdAt))
      .limit(limit);
  }

  static async findEmailEventById(id: string, userId?: string) {
    const db = getDatabase();
    if (!db) return null;
    const { emailEvents } = getTables();

    const [event] = await db
      .select()
      .from(emailEvents)
      .where(
        userId
          ? and(eq(emailEvents.id, id), eq(emailEvents.userId, userId))
          : eq(emailEvents.id, id),
      )
      .limit(1);

    return event ?? null;
  }

  static async listUsers(limit: number) {
    const db = getDatabase();
    if (!db) return [];
    const { apiKeys, apiUsageEvents, emailEvents, users } = getTables();

    const rows = await db
      .select()
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(limit);

    return await Promise.all(
      rows.map(async (user) => {
        const [[apiKeyTotal], [requestTotal], [emailTotal]] = await Promise.all([
          db
            .select({ count: count() })
            .from(apiKeys)
            .where(and(eq(apiKeys.userId, user.id), isNull(apiKeys.revokedAt))),
          db
            .select({ count: count() })
            .from(apiUsageEvents)
            .where(eq(apiUsageEvents.userId, user.id)),
          db
            .select({ count: count() })
            .from(emailEvents)
            .where(eq(emailEvents.userId, user.id)),
        ]);

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          status: user.status,
          apiKeyCount: apiKeyTotal?.count ?? 0,
          requestCount: requestTotal?.count ?? 0,
          emailCount: emailTotal?.count ?? 0,
          lastSeenAt: user.lastSeenAt,
          createdAt: user.createdAt,
        };
      }),
    );
  }

  static async listApiKeys(limit: number) {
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
        logger.debug({ error }, "Database query cancelled");
      } else {
        logger.error({ error }, "Database operation failed");
      }
      return fallback;
    }
  }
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
