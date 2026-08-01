CREATE TABLE IF NOT EXISTS `team_goals` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `scope` text NOT NULL,
  `target` text NOT NULL,
  `note` text,
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `active` integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `team_goals_company_scope_active_idx` ON `team_goals` (`company`, `scope`, `active`);
