CREATE TABLE `email_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`api_key_id` text,
	`request_id` text,
	`job_id` text,
	`to` text NOT NULL,
	`subject` text NOT NULL,
	`status` text NOT NULL,
	`provider` text,
	`message_id` text,
	`error` text,
	`metadata` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`api_key_id`) REFERENCES `api_keys`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `email_events_user_created_idx` ON `email_events` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_events_api_key_created_idx` ON `email_events` (`api_key_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_events_status_created_idx` ON `email_events` (`status`,`created_at`);