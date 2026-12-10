ALTER TYPE "public"."usage_kind" ADD VALUE 'service';--> statement-breakpoint
CREATE TABLE "tenant_service_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"service" text NOT NULL,
	"name" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenant_service_accounts" ADD CONSTRAINT "tenant_service_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tenant_service_accounts_tenant_service_idx" ON "tenant_service_accounts" USING btree ("tenant_id","service","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_service_accounts_tenant_name_idx" ON "tenant_service_accounts" USING btree ("tenant_id","name");