import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import * as dbSchema from "./schema";

export type Database = PostgresJsDatabase<typeof dbSchema>;

let database: Database | null | undefined;
let sqlClient: postgres.Sql | null | undefined;
let databaseDriver: "postgres" | "none" | undefined;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Ping the database.
 * Use this in health checks instead of calling db.execute() directly.
 */
export async function pingDatabase(): Promise<void> {
  const db = getDatabase();
  if (!db) throw new Error("No database configured");
  await db.execute(sql`select 1`);
}

/**
 * Return the cached database instance.
 *
 * Returns `null` when no database is available.
 */
export function getDatabase(): Database | null {
  if (database !== undefined) return database;

  if (!env.DATABASE_URL) {
    database = null;
    sqlClient = null;
    databaseDriver = "none";
    logger.warn("DATABASE_URL is not configured; auth and usage persistence is disabled");
    return null;
  }

  sqlClient = postgres(env.DATABASE_URL, {
    max: Number(env.DATABASE_POOL_SIZE),
    idle_timeout: 20,
    connect_timeout: 10,
    // Cap any single statement so a slow query can't pile up the pool and
    // cascade into request-wide cancellations (postgres code 57014).
    connection: { statement_timeout: 30_000 },
  });
  database = drizzle(sqlClient, { schema: dbSchema });
  databaseDriver = "postgres";
  return database;
}

export function getDatabaseDriver(): "postgres" | "none" | undefined {
  return databaseDriver;
}

export function resetDatabase(): void {
  void sqlClient?.end({ timeout: 0 }).catch(() => {});
  sqlClient = undefined;
  database = undefined;
  databaseDriver = undefined;
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) await sqlClient.end({ timeout: 5 });
  sqlClient = undefined;
  database = undefined;
  databaseDriver = undefined;
}
