import { and, asc, eq } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { tenantAiProviders, type TenantAiProviderConfig } from "../../db/schema";

export type DbTenantAiProvider = typeof tenantAiProviders.$inferSelect;

function requireDb() {
  const db = getDatabase();
  if (!db) throw new Error("Database is not configured");
  return db;
}

/** Tenant AI provider accounts. Every query is scoped by tenant id. */
export const AiProviderRepository = {
  async list(tenantId: string): Promise<DbTenantAiProvider[]> {
    return requireDb()
      .select()
      .from(tenantAiProviders)
      .where(eq(tenantAiProviders.tenantId, tenantId))
      .orderBy(asc(tenantAiProviders.priority), asc(tenantAiProviders.createdAt));
  },

  async listEnabled(tenantId: string): Promise<DbTenantAiProvider[]> {
    return requireDb()
      .select()
      .from(tenantAiProviders)
      .where(and(eq(tenantAiProviders.tenantId, tenantId), eq(tenantAiProviders.enabled, true)))
      .orderBy(asc(tenantAiProviders.priority), asc(tenantAiProviders.createdAt));
  },

  async find(tenantId: string, id: string): Promise<DbTenantAiProvider | null> {
    const [row] = await requireDb()
      .select()
      .from(tenantAiProviders)
      .where(and(eq(tenantAiProviders.tenantId, tenantId), eq(tenantAiProviders.id, id)))
      .limit(1);
    return row ?? null;
  },

  async create(input: {
    id: string;
    tenantId: string;
    name: string;
    type: DbTenantAiProvider["type"];
    priority: number;
    enabled: boolean;
    config: TenantAiProviderConfig;
    secretCiphertext: string;
  }): Promise<DbTenantAiProvider> {
    const [row] = await requireDb().insert(tenantAiProviders).values(input).returning();
    if (!row) throw new Error("AI provider insert returned no row");
    return row;
  },

  async update(
    tenantId: string,
    id: string,
    patch: Partial<Pick<DbTenantAiProvider, "name" | "priority" | "enabled" | "config" | "secretCiphertext">>,
  ): Promise<DbTenantAiProvider | null> {
    const [row] = await requireDb()
      .update(tenantAiProviders)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(tenantAiProviders.tenantId, tenantId), eq(tenantAiProviders.id, id)))
      .returning();
    return row ?? null;
  },

  async remove(tenantId: string, id: string): Promise<boolean> {
    const rows = await requireDb()
      .delete(tenantAiProviders)
      .where(and(eq(tenantAiProviders.tenantId, tenantId), eq(tenantAiProviders.id, id)))
      .returning({ id: tenantAiProviders.id });
    return rows.length > 0;
  },
};
