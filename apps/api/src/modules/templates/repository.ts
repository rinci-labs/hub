import { and, asc, eq, like, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { emailTemplates, type EmailTemplateVariable } from "../../db/schema";

export type DbEmailTemplate = typeof emailTemplates.$inferSelect;

export type EmailTemplateFields = {
  slug: string;
  name: string;
  description: string | null;
  subject: string;
  html: string;
  text: string | null;
  variables: EmailTemplateVariable[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

function requireDb() {
  const db = getDatabase();
  if (!db) throw new Error("Database is not configured");
  return db;
}

/** Email templates. Every query is scoped by tenant id. */
export const EmailTemplateRepository = {
  async list(tenantId: string): Promise<DbEmailTemplate[]> {
    return requireDb()
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.tenantId, tenantId))
      .orderBy(asc(emailTemplates.name), asc(emailTemplates.slug));
  },

  /** By id when `ref` is a UUID, otherwise by slug. */
  async find(tenantId: string, ref: string): Promise<DbEmailTemplate | null> {
    const match = isUuid(ref) ? eq(emailTemplates.id, ref.toLowerCase()) : eq(emailTemplates.slug, ref);
    const [row] = await requireDb()
      .select()
      .from(emailTemplates)
      .where(and(eq(emailTemplates.tenantId, tenantId), match))
      .limit(1);
    return row ?? null;
  },

  /** Slugs of this tenant that start with `prefix`, to pick a free one. */
  async slugsLike(tenantId: string, prefix: string): Promise<string[]> {
    const rows = await requireDb()
      .select({ slug: emailTemplates.slug })
      .from(emailTemplates)
      .where(and(eq(emailTemplates.tenantId, tenantId), like(emailTemplates.slug, `${prefix}%`)));
    return rows.map((row) => row.slug);
  },

  async create(input: EmailTemplateFields & { tenantId: string; updatedBy: string | null }): Promise<DbEmailTemplate> {
    const [row] = await requireDb().insert(emailTemplates).values(input).returning();
    if (!row) throw new Error("Email template insert returned no row");
    return row;
  },

  /** Applies `patch` and increments the version. */
  async update(
    tenantId: string,
    id: string,
    patch: Partial<EmailTemplateFields>,
    updatedBy: string | null,
  ): Promise<DbEmailTemplate | null> {
    const [row] = await requireDb()
      .update(emailTemplates)
      .set({ ...patch, updatedBy, updatedAt: new Date(), version: sql`${emailTemplates.version} + 1` })
      .where(and(eq(emailTemplates.tenantId, tenantId), eq(emailTemplates.id, id)))
      .returning();
    return row ?? null;
  },

  async remove(tenantId: string, id: string): Promise<boolean> {
    const rows = await requireDb()
      .delete(emailTemplates)
      .where(and(eq(emailTemplates.tenantId, tenantId), eq(emailTemplates.id, id)))
      .returning({ id: emailTemplates.id });
    return rows.length > 0;
  },
};
