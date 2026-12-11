/**
 * Apply pending Drizzle migrations and convert legacy BullMQ repeatable
 * jobs, then exit. Runs as an init container
 * before the API and worker start (see infra/kubernetes/hub/api.yaml).
 *
 * A Postgres advisory lock makes concurrent runs (several replicas starting
 * at once) wait for each other instead of applying the same migration twice.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { logger } from "../libs/logger";

const MIGRATION_LOCK_ID = 727_001;

export async function runMigrations(databaseUrl: string, migrationsFolder: string): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    try {
      await migrate(drizzle(sql), { migrationsFolder });
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_ID})`;
    }
  } finally {
    await sql.end();
  }
}

/** Convert BullMQ 5 repeatable task jobs to Job Schedulers (see infra/migrate-legacy-schedules). */
async function migrateQueues(): Promise<void> {
  if (!process.env.REDIS_URL) return;
  const [{ Queue }, { default: Redis }, { getBullMqConnectionOptions }, { TASK_QUEUE_NAME }, legacy] =
    await Promise.all([
      import("bullmq"),
      import("ioredis"),
      import("../libs/redis"),
      import("../libs/queue-names"),
      import("../infra/migrate-legacy-schedules"),
    ]);
  const connection = getBullMqConnectionOptions();
  const queue = new Queue(TASK_QUEUE_NAME, { connection });
  const { url, ...redisOptions } = connection;
  const redis = new Redis(url, redisOptions);
  try {
    const migrated = await legacy.migrateLegacyTaskSchedules({
      getDelayed: async () => (await queue.getDelayed()) as unknown as Awaited<
        ReturnType<Parameters<typeof legacy.migrateLegacyTaskSchedules>[0]["getDelayed"]>
      >,
      getJobScheduler: (id) => queue.getJobScheduler(id),
      upsertJobScheduler: (id, repeat, template) => queue.upsertJobScheduler(id, repeat, template),
      removeJobScheduler: (id) => queue.removeJobScheduler(id),
      remove: (jobId) => queue.remove(jobId),
      removeLegacyRepeatKey: async (key) => {
        await redis.zrem(queue.toKey("repeat"), key);
      },
    });
    logger.info({ migrated }, "Legacy repeatable task jobs checked");
  } finally {
    await queue.close();
    redis.disconnect();
  }
}

/**
 * Command-line entry: apply migrations, convert queue schedules, exit.
 * Exported so the container image can start it from a bundled build.
 */
export async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    logger.error("DATABASE_URL is required to run migrations");
    process.exit(1);
  }
  const folder = fileURLToPath(new URL("../../drizzle", import.meta.url));
  const startedAt = performance.now();
  try {
    await runMigrations(databaseUrl, folder);
    await migrateQueues();
    logger.info({ durationMs: Math.round(performance.now() - startedAt) }, "Database migrations applied");
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, "Database migration failed");
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
