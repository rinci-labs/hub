import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import * as dbSchema from "./schema";

export type Database = PostgresJsDatabase<typeof dbSchema>;

let database: Database | null | undefined;
let sqlClient: postgres.Sql | null | undefined;

const isBun = "Bun" in globalThis;

export function getDatabase(): Database | null {
  if (database !== undefined) return database;

  if (!env.DATABASE_URL) {
    database = null;
    sqlClient = null;
    logger.warn("DATABASE_URL is not configured; auth and usage persistence is disabled");
    return database;
  }

  sqlClient = postgres(env.DATABASE_URL, {
    // CF Workers: single connection, short idle timeout so stale connections
    // are not reused across isolate invocations.
    // Bun: use pool as configured.
    max: isBun ? Number(env.DATABASE_POOL_SIZE) : 1,
    idle_timeout: isBun ? 20 : 5,
    connect_timeout: 10,
    max_lifetime: isBun ? undefined : 30,
  });
  database = drizzle(sqlClient, { schema: dbSchema });
  return database;
}

/**
 * Reset the cached database instance.
 * Call this when a query fails due to a stale/dead connection so the next
 * request creates a fresh postgres client.
 */
export function resetDatabase(): void {
  void sqlClient?.end({ timeout: 0 }).catch(() => {});
  sqlClient = undefined;
  database = undefined;
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) await sqlClient.end({ timeout: 5 });
  sqlClient = undefined;
  database = undefined;
}
