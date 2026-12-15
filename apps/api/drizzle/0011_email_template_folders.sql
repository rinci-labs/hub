CREATE TABLE "email_template_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_templates" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "email_template_folders" ADD CONSTRAINT "email_template_folders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_template_folders_tenant_name_idx" ON "email_template_folders" USING btree ("tenant_id","name");--> statement-breakpoint
ALTER TABLE "email_templates" ADD CONSTRAINT "email_templates_folder_id_email_template_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."email_template_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_templates_folder_idx" ON "email_templates" USING btree ("folder_id");