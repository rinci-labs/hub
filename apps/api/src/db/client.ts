import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import * as dbSchema from "./schema";

export type Database = PostgresJsDatabase<typeof dbSchema>;

// The internal slot is typed as `unknown` because it may hold either a
// PostgresJsDatabase or a DrizzleD1Database, but both are structurally
// identical for the tables we have (same $inferSelect / $inferInsert shapes).
let database: unknown | null | undefined;
let sqlClient: postgres.Sql | null | undefined;
let databaseDriver: "d1" | "postgres" | "none" | undefined;

const isBun = "Bun" in globalThis;

// ---------------------------------------------------------------------------
// D1 initialisation (CF Workers only)
// ---------------------------------------------------------------------------
// We use a module-level top-level await so that getDatabase() stays
// synchronous.  CF Workers supports top-level await in ES modules.
// In Bun / Node the dynamic import of "cloudflare:workers" is caught and
// silently ignored, so this path is a no-op outside of CF Workers.

async function initD1(): Promise<void> {
  try {
    const cfMod = await import(/* @vite-ignore */ "cloudflare:workers");
    const cfEnv = (cfMod.env as unknown as Record<string, unknown>) ?? {};
    const d1 = cfEnv["DB"] as D1Database | undefined;

    if (!d1) {
      // No D1 binding — fall through; postgres path will handle DATABASE_URL.
      return;
    }

    const [{ drizzle: drizzleD1 }, d1SchemaModule] = await Promise.all([
      import("drizzle-orm/d1"),
      import("./schema.d1"),
    ]);

    database = drizzleD1(d1, { schema: d1SchemaModule.schema });
    databaseDriver = "d1";
    logger.info("Database initialised via Cloudflare D1");
  } catch {
    // "cloudflare:workers" not available (Bun / Node) — ignore.
  }
}

if (!isBun) {
  // Top-level await: initialise D1 before any request handler runs.
  // In Bun this block is skipped entirely.
  await initD1();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Ping the database — compatible with both postgres (.execute) and D1 (.run).
 * Use this in health checks instead of calling db.execute() directly.
 */
export async function pingDatabase(): Promise<void> {
  const db = getDatabase();
  if (!db) throw new Error("No database configured");
  const anyDb = db as unknown as Record<string, unknown>;
  if (typeof anyDb["run"] === "function") {
    // D1 / SQLite: DrizzleD1Database uses .run()
    await (anyDb["run"] as (query: unknown) => Promise<unknown>)(sql`select 1`);
  } else if (typeof anyDb["execute"] === "function") {
    // Postgres: PostgresJsDatabase uses .execute()
    await (anyDb["execute"] as (query: unknown) => Promise<unknown>)(sql`select 1`);
  } else {
    throw new Error("Database ping not supported for this driver");
  }
}

/**
 * Return the cached database instance.
 *
 * On CF Workers the database is pre-warmed by the top-level await above.
 * On Bun the postgres client is lazily created on the first call.
 *
 * Returns `null` when no database is available (neither D1 binding nor
 * DATABASE_URL is configured).
 */
export function getDatabase(): Database | null {
  // Already resolved (D1, postgres, or explicit null sentinel).
  if (database !== undefined) return database as Database | null;

  // Bun / Node: lazy postgres initialisation.
  if (!env.DATABASE_URL) {
    database = null;
    sqlClient = null;
    databaseDriver = "none";
    logger.warn("DATABASE_URL is not configured; auth and usage persistence is disabled");
    return null;
  }

  sqlClient = postgres(env.DATABASE_URL, {
    // Bun: use pool as configured.
    max: isBun ? Number(env.DATABASE_POOL_SIZE) : 1,
    idle_timeout: isBun ? 20 : 5,
    connect_timeout: 10,
    max_lifetime: isBun ? undefined : 30,
    // Cap any single statement so a slow query can't pile up the pool and
    // cascade into request-wide cancellations (postgres code 57014).
    connection: { statement_timeout: 30_000 },
  });
  database = drizzle(sqlClient, { schema: dbSchema });
  databaseDriver = "postgres";
  return database as Database;
}

export function getDatabaseDriver(): "d1" | "postgres" | "none" | undefined {
  return databaseDriver;
}

/**
 * Reset the cached database instance so the next `getDatabase()` call
 * creates a fresh connection.  Only resets the postgres client — D1 bindings
 * are stateless and do not need resetting.
 */
export function resetDatabase(): void {
  void sqlClient?.end({ timeout: 0 }).catch(() => {});
  sqlClient = undefined;
  // Reset only when running on postgres (D1 pre-warms at module load and
  // should stay cached for the lifetime of the isolate).
  // D1 is stateless — keep its cached reference. Only reset postgres slot.
  if (isBun) {
    database = undefined;
    databaseDriver = undefined;
  }
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) await sqlClient.end({ timeout: 5 });
  sqlClient = undefined;
  database = undefined;
  databaseDriver = undefined;
}
