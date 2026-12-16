CREATE TABLE IF NOT EXISTS `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `projects_user_id_idx` ON `projects` (`user_id`);
--> statement-breakpoint
ALTER TABLE `images` ADD `project_id` text REFERENCES projects(id) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `images_project_id_idx` ON `images` (`project_id`);
--> statement-breakpoint
ALTER TABLE `upload_batches` ADD `project_id` text REFERENCES projects(id) ON DELETE set null;
