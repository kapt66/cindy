CREATE TABLE `meka_submit_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`status` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`jira_key` text DEFAULT '' NOT NULL,
	`payload_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meka_submit_runs_session_updated_idx` ON `meka_submit_runs` (`session_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `meka_submit_runs_session_status_idx` ON `meka_submit_runs` (`session_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `meka_submit_runs_session_active_uidx` ON `meka_submit_runs` (`session_id`) WHERE status NOT IN ('completed', 'cancelled');--> statement-breakpoint
CREATE INDEX `meka_submit_runs_session_receipts_idx` ON `meka_submit_runs` (`session_id`,`completed_at`,`id`) WHERE status IN ('completed', 'cancelled');