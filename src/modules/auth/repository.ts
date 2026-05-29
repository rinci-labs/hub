import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDatabase, getDatabaseDriver } from "../../db/client";
import * as d1Schema from "../../db/schema.d1";
import * as pgSchema from "../../db/schema";
import { logger } from "../../libs/logger";
import type { AuthContext, AuthMethod, UserRole } from "./types";

const d1Tables = d1Schema as unknown as typeof pgSchema;

function getTables(): typeof pgSchema {
  return getDatabaseDriver() === "d1" ? d1Tables : pgSchema;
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

  static async createApiKey(input: {
    userId: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
    scopes: string[];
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
    const { apiUsageEvents } = getTables();

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usageFilter = userId ? eq(apiUsageEvents.userId, userId) : undefined;
    const usage24hFilter = userId
      ? and(eq(apiUsageEvents.userId, userId), gt(apiUsageEvents.createdAt, since24h))
      : gt(apiUsageEvents.createdAt, since24h);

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
      },
      recentUsage,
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

  static async safe<T>(operation: Promise<T>, fallback: T): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      logger.error({ error }, "Database operation failed");
      return fallback;
    }
  }
}
