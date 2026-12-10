import { and, asc, eq } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { tenantServiceAccounts, type TenantServiceAccountConfig } from "../../db/schema";

export type DbServiceAccount = typeof tenantServiceAccounts.$inferSelect;

function requireDb() {
  const db = getDatabase();
  if (!db) throw new Error("Database is not configured");
  return db;
}

const order = [asc(tenantServiceAccounts.service), asc(tenantServiceAccounts.priority), asc(tenantServiceAccounts.createdAt)];

/** Accounts for outside services. Every query is scoped by tenant id. */
export const ServiceAccountRepository = {
  async list(tenantId: string): Promise<DbServiceAccount[]> {
    return requireDb()
      .select()
      .from(tenantServiceAccounts)
      .where(eq(tenantServiceAccounts.tenantId, tenantId))
      .orderBy(...order);
  },

  async listEnabled(tenantId: string, service: string): Promise<DbServiceAccount[]> {
    return requireDb()
      .select()
      .from(tenantServiceAccounts)
      .where(
        and(
          eq(tenantServiceAccounts.tenantId, tenantId),
          eq(tenantServiceAccounts.service, service),
          eq(tenantServiceAccounts.enabled, true),
        ),
      )
      .orderBy(...order);
  },

  async find(tenantId: string, id: string): Promise<DbServiceAccount | null> {
    const [row] = await requireDb()
      .select()
      .from(tenantServiceAccounts)
      .where(and(eq(tenantServiceAccounts.tenantId, tenantId), eq(tenantServiceAccounts.id, id)))
      .limit(1);
    return row ?? null;
  },

  async create(input: {
    id: string;
    tenantId: string;
    service: string;
    name: string;
    priority: number;
    enabled: boolean;
    config: TenantServiceAccountConfig;
    secretCiphertext: string;
  }): Promise<DbServiceAccount> {
    const [row] = await requireDb().insert(tenantServiceAccounts).values(input).returning();
    if (!row) throw new Error("Service account insert returned no row");
    return row;
  },

  async update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<DbServiceAccount, "name" | "priority" | "enabled" | "config" | "secretCiphertext">>,
  ): Promise<DbServiceAccount | null> {
    const [row] = await requireDb()
      .update(tenantServiceAccounts)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(tenantServiceAccounts.tenantId, tenantId), eq(tenantServiceAccounts.id, id)))
      .returning();
    return row ?? null;
  },

  async remove(tenantId: string, id: string): Promise<boolean> {
    const rows = await requireDb()
      .delete(tenantServiceAccounts)
      .where(and(eq(tenantServiceAccounts.tenantId, tenantId), eq(tenantServiceAccounts.id, id)))
      .returning({ id: tenantServiceAccounts.id });
    return rows.length > 0;
  },
};
