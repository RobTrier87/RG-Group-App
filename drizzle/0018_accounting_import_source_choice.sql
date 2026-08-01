CREATE TABLE IF NOT EXISTS `accounting_import_settings` (
  `id` integer PRIMARY KEY NOT NULL,
  `active_provider` text NOT NULL DEFAULT 'undecided',
  `decided_by` integer,
  `decided_at` text,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT OR IGNORE INTO `accounting_import_settings` (`id`, `active_provider`, `updated_at`)
VALUES (1, 'undecided', CURRENT_TIMESTAMP);
--> statement-breakpoint
PRAGMA optimize;
