CREATE TYPE "public"."email_event_status" AS ENUM('queued', 'processing', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."email_provider" AS ENUM('smtp', 'resend');--> statement-breakpoint
CREATE TABLE "email_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"api_key_id" uuid,
	"request_id" text,
	"job_id" text,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"status" "email_event_status" NOT NULL,
	"provider" "email_provider",
	"message_id" text,
	"error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_events_user_created_idx" ON "email_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "email_events_api_key_created_idx" ON "email_events" USING btree ("api_key_id","created_at");--> statement-breakpoint
CREATE INDEX "email_events_status_created_idx" ON "email_events" USING btree ("status","created_at");