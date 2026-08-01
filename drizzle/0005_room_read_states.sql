CREATE TABLE IF NOT EXISTS `room_read_states` (
  `room_id` integer NOT NULL,
  `user_id` integer NOT NULL,
  `last_read_message_id` integer NOT NULL DEFAULT 0,
  `last_read_at` text NOT NULL,
  PRIMARY KEY (`room_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `room_read_states_room_message_idx` ON `room_read_states` (`room_id`, `last_read_message_id`);
