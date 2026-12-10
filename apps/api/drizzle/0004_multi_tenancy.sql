CREATE TYPE "public"."domain_status" AS ENUM('pending', 'verified');--> statement-breakpoint
CREATE TYPE "public"."tenant_role" AS ENUM('owner', 'admin', 'member');--> statement-breakpoint
CREATE TYPE "public"."tenant_status" AS ENUM('active', 'suspended');--> statement-breakpoint
CREATE TABLE "tenant_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"status" "domain_status" DEFAULT 'pending' NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_email_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "email_provider" NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_members" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "tenant_role" DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_members_tenant_id_user_id_pk" PRIMARY KEY("tenant_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"status" "tenant_status" DEFAULT 'active' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Existing data predates tenancy: it all moves into a "default" tenant.
INSERT INTO "tenants" ("id", "slug", "name", "settings")
VALUES (
	'00000000-0000-4000-8000-000000000001',
	'default',
	'Default',
	'{"allowPlatformProviders": true, "enforceVerifiedDomains": false, "allowAdhocSmtp": true}'::jsonb
)
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "tenant_members" ("tenant_id", "user_id", "role")
SELECT
	'00000000-0000-4000-8000-000000000001',
	"id",
	(CASE WHEN "role" IN ('admin', 'service') THEN 'owner' WHEN "role" = 'manager' THEN 'admin' ELSE 'member' END)::"tenant_role"
FROM "users"
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
UPDATE "api_keys" SET "tenant_id" = '00000000-0000-4000-8000-000000000001' WHERE "tenant_id" IS NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "api_usage_events" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
ALTER TABLE "app_logs" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
ALTER TABLE "auth_events" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
ALTER TABLE "email_events" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
UPDATE "api_usage_events" SET "tenant_id" = '00000000-0000-4000-8000-000000000001' WHERE "tenant_id" IS NULL;--> statement-breakpoint
UPDATE "app_logs" SET "tenant_id" = '00000000-0000-4000-8000-000000000001' WHERE "tenant_id" IS NULL;--> statement-breakpoint
UPDATE "auth_events" SET "tenant_id" = '00000000-0000-4000-8000-000000000001' WHERE "tenant_id" IS NULL AND "user_id" IS NOT NULL;--> statement-breakpoint
UPDATE "email_events" SET "tenant_id" = '00000000-0000-4000-8000-000000000001' WHERE "tenant_id" IS NULL;--> statement-breakpoint
ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_email_providers" ADD CONSTRAINT "tenant_email_providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_domains_verified_domain_idx" ON "tenant_domains" USING btree ("domain") WHERE "tenant_domains"."status" = 'verified';--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_domains_tenant_domain_idx" ON "tenant_domains" USING btree ("tenant_id","domain");--> statement-breakpoint
CREATE INDEX "tenant_domains_tenant_idx" ON "tenant_domains" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "tenant_email_providers_tenant_priority_idx" ON "tenant_email_providers" USING btree ("tenant_id","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_email_providers_tenant_name_idx" ON "tenant_email_providers" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE INDEX "tenant_members_user_idx" ON "tenant_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_slug_idx" ON "tenants" USING btree ("slug");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_usage_events" ADD CONSTRAINT "api_usage_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_logs" ADD CONSTRAINT "app_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_events" ADD CONSTRAINT "auth_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_provider_id_tenant_email_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."tenant_email_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_tenant_idx" ON "api_keys" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "api_usage_events_tenant_created_idx" ON "api_usage_events" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "app_logs_tenant_created_idx" ON "app_logs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "auth_events_tenant_created_idx" ON "auth_events" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "email_events_tenant_created_idx" ON "email_events" USING btree ("tenant_id","created_at");