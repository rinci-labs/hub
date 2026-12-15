import { and, asc, count, eq, like, sql } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { emailTemplateFolders, emailTemplates, type EmailTemplateVariable } from "../../db/schema";

export type DbEmailTemplate = typeof emailTemplates.$inferSelect;
export type DbEmailTemplateFolder = typeof emailTemplateFolders.$inferSelect;
export type DbFolderWithCount = DbEmailTemplateFolder & { templateCount: number };

export type EmailTemplateFields = {
  folderId: string | null;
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

  /** Moves a template to a folder (null: out of any folder). Content, version and updatedAt stay. */
  async move(tenantId: string, id: string, folderId: string | null): Promise<DbEmailTemplate | null> {
    const [row] = await requireDb()
      .update(emailTemplates)
      .set({ folderId })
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

/** Template folders. Every query is scoped by tenant id. */
export const EmailTemplateFolderRepository = {
  /** Folders by name, each with the number of templates in it. */
  async list(tenantId: string): Promise<DbFolderWithCount[]> {
    const rows = await requireDb()
      .select({ folder: emailTemplateFolders, templateCount: count(emailTemplates.id) })
      .from(emailTemplateFolders)
      .leftJoin(
        emailTemplates,
        and(eq(emailTemplates.folderId, emailTemplateFolders.id), eq(emailTemplates.tenantId, tenantId)),
      )
      .where(eq(emailTemplateFolders.tenantId, tenantId))
      .groupBy(emailTemplateFolders.id)
      .orderBy(asc(emailTemplateFolders.name));
    return rows.map((row) => ({ ...row.folder, templateCount: Number(row.templateCount) }));
  },

  async find(tenantId: string, id: string): Promise<DbEmailTemplateFolder | null> {
    if (!isUuid(id)) return null;
    const [row] = await requireDb()
      .select()
      .from(emailTemplateFolders)
      .where(and(eq(emailTemplateFolders.tenantId, tenantId), eq(emailTemplateFolders.id, id.toLowerCase())))
      .limit(1);
    return row ?? null;
  },

  async count(tenantId: string): Promise<number> {
    const [row] = await requireDb()
      .select({ value: count() })
      .from(emailTemplateFolders)
      .where(eq(emailTemplateFolders.tenantId, tenantId));
    return Number(row?.value ?? 0);
  },

  async create(tenantId: string, name: string): Promise<DbEmailTemplateFolder> {
    const [row] = await requireDb().insert(emailTemplateFolders).values({ tenantId, name }).returning();
    if (!row) throw new Error("Template folder insert returned no row");
    return row;
  },

  async rename(tenantId: string, id: string, name: string): Promise<DbEmailTemplateFolder | null> {
    const [row] = await requireDb()
      .update(emailTemplateFolders)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(emailTemplateFolders.tenantId, tenantId), eq(emailTemplateFolders.id, id)))
      .returning();
    return row ?? null;
  },

  /** Deletes the folder; the foreign key moves its templates out of any folder. */
  async remove(tenantId: string, id: string): Promise<boolean> {
    const rows = await requireDb()
      .delete(emailTemplateFolders)
      .where(and(eq(emailTemplateFolders.tenantId, tenantId), eq(emailTemplateFolders.id, id)))
      .returning({ id: emailTemplateFolders.id });
    return rows.length > 0;
  },
};
