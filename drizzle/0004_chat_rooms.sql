CREATE TABLE IF NOT EXISTS `chat_rooms` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `slug` text NOT NULL,
  `name` text NOT NULL,
  `kind` text NOT NULL,
  `company` text,
  `created_by` integer,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `chat_rooms_slug_unique` ON `chat_rooms` (`slug`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_room_members` (
  `room_id` integer NOT NULL,
  `user_id` integer NOT NULL,
  `joined_at` text NOT NULL,
  PRIMARY KEY (`room_id`, `user_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `room_messages` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `room_id` integer NOT NULL,
  `author_id` integer NOT NULL,
  `body` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `room_messages_room_created_idx` ON `room_messages` (`room_id`, `created_at`);
