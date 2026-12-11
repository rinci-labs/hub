import { eq } from "drizzle-orm";
import { getDatabase } from "../../db/client";
import { platformSettings } from "../../db/schema";

/** Rows of platform-wide settings, one JSON object per key ("auth", ...). */
export const PlatformSettingsRepository = {
  async get(key: string): Promise<{ value: Record<string, unknown>; updatedAt: Date } | null> {
    const db = getDatabase();
    if (!db) return null;
    const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, key)).limit(1);
    return row ? { value: row.value, updatedAt: row.updatedAt } : null;
  },

  async set(key: string, value: Record<string, unknown>, updatedBy: string | null): Promise<void> {
    const db = getDatabase();
    if (!db) throw new Error("Database is not configured");
    const updatedAt = new Date();
    await db
      .insert(platformSettings)
      .values({ key, value, updatedAt, updatedBy })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt, updatedBy } });
  },
};
