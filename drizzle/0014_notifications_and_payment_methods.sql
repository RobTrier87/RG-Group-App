ALTER TABLE `push_subscriptions` ADD COLUMN `chat_enabled` integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD COLUMN `task_enabled` integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE `accounting_todos` ADD COLUMN `assigned_user_id` integer;
--> statement-breakpoint
ALTER TABLE `accounting_todos` ADD COLUMN `due_at` text;
--> statement-breakpoint
ALTER TABLE `accounting_todos` ADD COLUMN `new_push_sent_at` text;
--> statement-breakpoint
ALTER TABLE `accounting_todos` ADD COLUMN `due_push_sent_at` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_todos_due_idx`
ON `accounting_todos` (`status`, `due_at`, `due_push_sent_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `reminders` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `body` text NOT NULL,
  `recipient_user_id` integer NOT NULL,
  `due_at` text NOT NULL,
  `status` text NOT NULL DEFAULT 'open',
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `due_push_sent_at` text,
  `completed_by` integer,
  `completed_at` text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `reminders_due_idx`
ON `reminders` (`status`, `due_at`, `due_push_sent_at`);
--> statement-breakpoint
UPDATE `receipt_uploads`
SET `payment_method` = CASE
  WHEN `payment_method` = 'bank_account' THEN 'bank_transfer'
  WHEN `payment_method` = 'ec_card' THEN 'debit_card'
  WHEN `payment_method` IN ('visa', 'credit_card', 'other_card') THEN 'credit_card'
  ELSE `payment_method`
END;
--> statement-breakpoint
PRAGMA optimize;
