import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../config/env";
import { logger } from "../libs/logger";
import * as dbSchema from "./schema";

export type Database = PostgresJsDatabase<typeof dbSchema>;

let database: Database | null | undefined;
let sqlClient: postgres.Sql | null | undefined;

export function getDatabase(): Database | null {
  if (database !== undefined) return database;

  if (!env.DATABASE_URL) {
    database = null;
    sqlClient = null;
    logger.warn("DATABASE_URL is not configured; auth and usage persistence is disabled");
    return database;
  }

  sqlClient = postgres(env.DATABASE_URL, {
    max: Number(env.DATABASE_POOL_SIZE),
    idle_timeout: 20,
    connect_timeout: 10,
  });
  database = drizzle(sqlClient, { schema: dbSchema });
  return database;
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) await sqlClient.end({ timeout: 5 });
  sqlClient = undefined;
  database = undefined;
}
