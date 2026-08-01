CREATE TABLE IF NOT EXISTS `assistant_messages` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `owner_id` integer NOT NULL,
  `scope` text NOT NULL,
  `author` text NOT NULL,
  `body` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `assistant_messages_owner_scope_created_idx` ON `assistant_messages` (`owner_id`, `scope`, `created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `assistant_action_log` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `user_id` integer NOT NULL,
  `action` text NOT NULL,
  `summary` text NOT NULL,
  `payload` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `assistant_action_log_user_created_idx` ON `assistant_action_log` (`user_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `integration_connections` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `provider` text NOT NULL,
  `status` text NOT NULL DEFAULT 'not_configured',
  `account_label` text,
  `scopes` text,
  `encrypted_secret` text,
  `last_synced_at` text,
  `last_error` text,
  `created_by` integer NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `integration_connections_provider_idx` ON `integration_connections` (`provider`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `integration_oauth_states` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `provider` text NOT NULL,
  `state` text NOT NULL,
  `user_id` integer NOT NULL,
  `expires_at` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `integration_oauth_states_state_idx` ON `integration_oauth_states` (`state`);
