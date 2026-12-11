/**
 * Make an existing user a platform admin and owner of the default tenant.
 * Used once after self-hosting: sign up in the dashboard, then run
 *
 *   docker compose run --rm api bun run src/db/promote-admin.ts you@example.com
 *
 * Platform admins manage platform settings (providers, quotas) and can act
 * on every tenant.
 */
import postgres from "postgres";
import { DEFAULT_TENANT_ID } from "./schema";

const email = process.argv[2]?.trim().toLowerCase();
const databaseUrl = process.env.DATABASE_URL;

if (!email || !databaseUrl) {
  console.error("Usage: DATABASE_URL=... bun run src/db/promote-admin.ts <email>");
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
try {
  const [user] = await sql<{ id: string; email_verified: boolean }[]>`
    update users set role = 'admin', updated_at = now()
    where email = ${email}
    returning id, email_verified`;
  if (!user) {
    console.error(`No user with email ${email}. Sign up in the dashboard first.`);
    process.exit(1);
  }
  await sql`
    insert into tenant_members (tenant_id, user_id, role)
    values (${DEFAULT_TENANT_ID}, ${user.id}, 'owner')
    on conflict (tenant_id, user_id) do update set role = 'owner'`;
  console.log(`${email} is now a platform admin and owner of the default tenant.`);
  if (!user.email_verified) {
    console.log("Note: this email is not verified yet; open the verification link before signing in.");
  }
} finally {
  await sql.end();
}
