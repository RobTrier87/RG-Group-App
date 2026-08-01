ALTER TABLE `room_messages` ADD COLUMN `attachment_key` text;
--> statement-breakpoint
ALTER TABLE `room_messages` ADD COLUMN `attachment_name` text;
--> statement-breakpoint
ALTER TABLE `room_messages` ADD COLUMN `attachment_type` text;
--> statement-breakpoint
ALTER TABLE `room_messages` ADD COLUMN `attachment_size_bytes` integer;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `push_subscriptions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `user_id` integer NOT NULL,
  `endpoint` text NOT NULL,
  `p256dh` text NOT NULL,
  `auth` text NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL,
  `sound` integer DEFAULT 1 NOT NULL,
  `vibration` integer DEFAULT 1 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `push_subscriptions_endpoint_unique` ON `push_subscriptions` (`endpoint`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `push_subscriptions_user_idx` ON `push_subscriptions` (`user_id`);
