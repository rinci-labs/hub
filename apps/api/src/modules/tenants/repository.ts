import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import {
  DEFAULT_TENANT_ID,
  apiKeys,
  tenantDomains,
  tenantEmailProviders,
  tenantInvitations,
  tenantMembers,
  tenants,
  users,
  type TenantProviderConfig,
  type TenantSettings,
} from "../../db/schema";
import type { TenantRole } from "../auth/types";

export type DbTenant = typeof tenants.$inferSelect;
export type DbTenantDomain = typeof tenantDomains.$inferSelect;
export type DbTenantEmailProvider = typeof tenantEmailProviders.$inferSelect;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireDb() {
  const db = getDatabase();
  if (!db) throw new Error("Database is not configured");
  return db;
}

/**
 * Data access for tenants and everything they own. Every query that reads
 * tenant-owned rows takes the tenant id explicitly, so a caller can never
 * reach another tenant's data by passing only a row id.
 */
export class TenantRepository {
  // ---------------------------------------------------------------- tenants

  static async findByIdOrSlug(value: string): Promise<DbTenant | null> {
    const db = requireDb();
    const normalized = value.trim().toLowerCase();
    const [tenant] = await db
      .select()
      .from(tenants)
      .where(
        UUID_PATTERN.test(normalized)
          ? or(eq(tenants.id, normalized), eq(tenants.slug, normalized))
          : eq(tenants.slug, normalized),
      )
      .limit(1);
    return tenant ?? null;
  }

  static async findById(id: string): Promise<DbTenant | null> {
    const db = requireDb();
    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    return tenant ?? null;
  }

  static findDefault(): Promise<DbTenant | null> {
    return this.findById(DEFAULT_TENANT_ID);
  }

  static async listAll(limit: number) {
    const db = requireDb();
    return db.select().from(tenants).orderBy(asc(tenants.createdAt)).limit(limit);
  }

  static async listForUser(userId: string) {
    const db = requireDb();
    return db
      .select({ tenant: tenants, role: tenantMembers.role })
      .from(tenantMembers)
      .innerJoin(tenants, eq(tenantMembers.tenantId, tenants.id))
      .where(eq(tenantMembers.userId, userId))
      .orderBy(asc(tenantMembers.createdAt));
  }

  static async countOwnedBy(userId: string): Promise<number> {
    const db = requireDb();
    const [row] = await db
      .select({ count: count() })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.role, "owner")));
    return Number(row?.count ?? 0);
  }

  static async create(
    input: { slug: string; name: string; settings: TenantSettings },
    ownerUserId: string,
  ): Promise<DbTenant> {
    const db = requireDb();
    return db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({ slug: input.slug, name: input.name, settings: input.settings })
        .returning();
      if (!tenant) throw new Error("Tenant insert returned no row");
      await tx.insert(tenantMembers).values({
        tenantId: tenant.id,
        userId: ownerUserId,
        role: "owner",
      });
      return tenant;
    });
  }

  static async update(
    id: string,
    patch: Partial<Pick<DbTenant, "name" | "status" | "settings">>,
  ): Promise<DbTenant | null> {
    const db = requireDb();
    const [tenant] = await db
      .update(tenants)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(tenants.id, id))
      .returning();
    return tenant ?? null;
  }

  // ---------------------------------------------------------------- members

  static async getMembership(tenantId: string, userId: string): Promise<TenantRole | null> {
    const db = requireDb();
    const [row] = await db
      .select({ role: tenantMembers.role })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)))
      .limit(1);
    return row?.role ?? null;
  }

  static async listMembers(tenantId: string, limit: number) {
    const db = requireDb();
    const rows = await db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        status: users.status,
        role: tenantMembers.role,
        joinedAt: tenantMembers.createdAt,
        lastSeenAt: users.lastSeenAt,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(tenantMembers.userId, users.id))
      .where(eq(tenantMembers.tenantId, tenantId))
      .orderBy(asc(tenantMembers.createdAt))
      .limit(limit);

    if (rows.length === 0) return [];

    const keyCounts = await db
      .select({ userId: apiKeys.userId, count: count() })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          isNull(apiKeys.revokedAt),
          inArray(
            apiKeys.userId,
            rows.map((row) => row.userId),
          ),
        ),
      )
      .groupBy(apiKeys.userId);
    const keyCountByUser = new Map(keyCounts.map((row) => [row.userId, Number(row.count)]));

    return rows.map((row) => ({ ...row, apiKeyCount: keyCountByUser.get(row.userId) ?? 0 }));
  }

  static async countOwners(tenantId: string): Promise<number> {
    const db = requireDb();
    const [row] = await db
      .select({ count: count() })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, "owner")));
    return Number(row?.count ?? 0);
  }

  static async upsertMember(tenantId: string, userId: string, role: TenantRole): Promise<void> {
    const db = requireDb();
    await db
      .insert(tenantMembers)
      .values({ tenantId, userId, role })
      .onConflictDoUpdate({
        target: [tenantMembers.tenantId, tenantMembers.userId],
        set: { role },
      });
  }

  /** Adds a membership only if none exists (never downgrades an existing role). */
  static async addMemberIfAbsent(tenantId: string, userId: string, role: TenantRole): Promise<void> {
    const db = requireDb();
    await db.insert(tenantMembers).values({ tenantId, userId, role }).onConflictDoNothing();
  }

  static async removeMember(tenantId: string, userId: string): Promise<boolean> {
    const db = requireDb();
    return db.transaction(async (tx) => {
      const removed = await tx
        .delete(tenantMembers)
        .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)))
        .returning();
      if (removed.length === 0) return false;
      // Keys a former member created for this tenant stop working with them.
      await tx
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(apiKeys.tenantId, tenantId),
            eq(apiKeys.userId, userId),
            isNull(apiKeys.revokedAt),
          ),
        );
      return true;
    });
  }

  // ------------------------------------------------------------ invitations

  static async findInvitation(tenantId: string, id: string) {
    const db = requireDb();
    const [row] = await db
      .select()
      .from(tenantInvitations)
      .where(and(eq(tenantInvitations.tenantId, tenantId), eq(tenantInvitations.id, id)))
      .limit(1);
    return row ?? null;
  }

  static async listPendingInvitations(tenantId: string) {
    const db = requireDb();
    return db
      .select()
      .from(tenantInvitations)
      .where(and(eq(tenantInvitations.tenantId, tenantId), eq(tenantInvitations.status, "pending")))
      .orderBy(asc(tenantInvitations.createdAt));
  }

  // ---------------------------------------------------------------- domains

  static async listDomains(tenantId: string) {
    const db = requireDb();
    return db
      .select()
      .from(tenantDomains)
      .where(eq(tenantDomains.tenantId, tenantId))
      .orderBy(asc(tenantDomains.domain));
  }

  static async findDomain(tenantId: string, id: string): Promise<DbTenantDomain | null> {
    const db = requireDb();
    const [domain] = await db
      .select()
      .from(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id)))
      .limit(1);
    return domain ?? null;
  }

  /** The verified claim on a domain, if any tenant holds one (pending claims are ignored). */
  static async findVerifiedDomain(domain: string): Promise<DbTenantDomain | null> {
    const db = requireDb();
    const [row] = await db
      .select()
      .from(tenantDomains)
      .where(and(eq(tenantDomains.domain, domain.toLowerCase()), eq(tenantDomains.status, "verified")))
      .limit(1);
    return row ?? null;
  }

  static async createDomain(input: {
    tenantId: string;
    domain: string;
    verificationToken: string;
  }): Promise<DbTenantDomain> {
    const db = requireDb();
    const [row] = await db.insert(tenantDomains).values(input).returning();
    if (!row) throw new Error("Domain insert returned no row");
    return row;
  }

  static async markDomainVerified(tenantId: string, id: string): Promise<DbTenantDomain | null> {
    const db = requireDb();
    const [row] = await db
      .update(tenantDomains)
      .set({ status: "verified", verifiedAt: new Date() })
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id)))
      .returning();
    return row ?? null;
  }

  static async deleteDomain(tenantId: string, id: string): Promise<boolean> {
    const db = requireDb();
    const removed = await db
      .delete(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id)))
      .returning({ id: tenantDomains.id });
    return removed.length > 0;
  }

  static async listVerifiedDomainNames(tenantId: string): Promise<string[]> {
    const db = requireDb();
    const rows = await db
      .select({ domain: tenantDomains.domain })
      .from(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.status, "verified")));
    return rows.map((row) => row.domain);
  }

  // ---------------------------------------------------------- email providers

  static async listProviders(tenantId: string) {
    const db = requireDb();
    return db
      .select()
      .from(tenantEmailProviders)
      .where(eq(tenantEmailProviders.tenantId, tenantId))
      .orderBy(asc(tenantEmailProviders.priority), asc(tenantEmailProviders.createdAt));
  }

  static async listEnabledProviders(tenantId: string) {
    const db = requireDb();
    return db
      .select()
      .from(tenantEmailProviders)
      .where(and(eq(tenantEmailProviders.tenantId, tenantId), eq(tenantEmailProviders.enabled, true)))
      .orderBy(asc(tenantEmailProviders.priority), asc(tenantEmailProviders.createdAt));
  }

  static async findProvider(tenantId: string, id: string): Promise<DbTenantEmailProvider | null> {
    const db = requireDb();
    const [row] = await db
      .select()
      .from(tenantEmailProviders)
      .where(and(eq(tenantEmailProviders.tenantId, tenantId), eq(tenantEmailProviders.id, id)))
      .limit(1);
    return row ?? null;
  }

  static async createProvider(input: {
    id: string;
    tenantId: string;
    name: string;
    type: DbTenantEmailProvider["type"];
    priority: number;
    enabled: boolean;
    config: TenantProviderConfig;
    secretCiphertext: string;
  }): Promise<DbTenantEmailProvider> {
    const db = requireDb();
    const [row] = await db.insert(tenantEmailProviders).values(input).returning();
    if (!row) throw new Error("Provider insert returned no row");
    return row;
  }

  static async updateProvider(
    tenantId: string,
    id: string,
    patch: Partial<
      Pick<DbTenantEmailProvider, "name" | "priority" | "enabled" | "config" | "secretCiphertext">
    >,
  ): Promise<DbTenantEmailProvider | null> {
    const db = requireDb();
    const [row] = await db
      .update(tenantEmailProviders)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(tenantEmailProviders.tenantId, tenantId), eq(tenantEmailProviders.id, id)))
      .returning();
    return row ?? null;
  }

  static async deleteProvider(tenantId: string, id: string): Promise<boolean> {
    const db = requireDb();
    const removed = await db
      .delete(tenantEmailProviders)
      .where(and(eq(tenantEmailProviders.tenantId, tenantId), eq(tenantEmailProviders.id, id)))
      .returning({ id: tenantEmailProviders.id });
    return removed.length > 0;
  }

  // ------------------------------------------------------------------ users

  static async findUserByEmail(email: string) {
    const db = requireDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);
    return user ?? null;
  }

}
