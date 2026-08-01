CREATE TABLE IF NOT EXISTS `accounting_todos` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `body` text NOT NULL,
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `completed_by` integer,
  `completed_at` text,
  `status` text NOT NULL DEFAULT 'open'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_todos_status_created_idx` ON `accounting_todos` (`status`, `created_at`);
