CREATE TABLE IF NOT EXISTS `upload_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`label` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `upload_batches_user_id_idx` ON `upload_batches` (`user_id`);
--> statement-breakpoint
ALTER TABLE `images` ADD `batch_id` text REFERENCES upload_batches(id) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `images_batch_id_idx` ON `images` (`batch_id`);
