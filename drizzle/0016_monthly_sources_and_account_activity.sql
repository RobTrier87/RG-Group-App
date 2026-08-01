ALTER TABLE `pos_daily_closures` ADD COLUMN `source_filename` text;
--> statement-breakpoint
ALTER TABLE `pos_daily_closures` ADD COLUMN `report_number` integer;
--> statement-breakpoint
ALTER TABLE `pos_daily_closures` ADD COLUMN `tips_cents` integer;
--> statement-breakpoint
DROP INDEX IF EXISTS `pos_daily_closures_company_date_unique`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `pos_daily_closures_company_date_idx`
ON `pos_daily_closures` (`company`, `business_date`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `pos_daily_closures_source_hash_unique`
ON `pos_daily_closures` (`source_hash`)
WHERE `source_hash` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_monthly_sources` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `month` text NOT NULL,
  `source_kind` text NOT NULL,
  `filename` text NOT NULL,
  `storage_key` text NOT NULL,
  `source_hash` text NOT NULL,
  `status` text NOT NULL DEFAULT 'review_required',
  `record_count` integer,
  `auxiliary_count` integer,
  `gross_cents` integer,
  `tips_cents` integer,
  `cash_cents` integer,
  `card_cents` integer,
  `external_cents` integer,
  `voucher_cents` integer,
  `credit_cents` integer,
  `debit_cents` integer,
  `payout_cents` integer,
  `opening_balance_cents` integer,
  `closing_balance_cents` integer,
  `reconciliation_difference_cents` integer,
  `note` text,
  `imported_by` integer,
  `imported_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_monthly_sources_hash_unique`
ON `accounting_monthly_sources` (`source_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_monthly_sources_month_idx`
ON `accounting_monthly_sources` (`company`, `month`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_account_transactions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `source_import_id` integer NOT NULL,
  `external_transaction_id` text NOT NULL,
  `booking_date` text NOT NULL,
  `reference` text NOT NULL,
  `amount_cents` integer NOT NULL,
  `available_balance_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `direction` text NOT NULL,
  `matching_status` text NOT NULL DEFAULT 'waiting_for_complete_receipts',
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_account_transactions_source_id_unique`
ON `accounting_account_transactions` (`source_import_id`, `external_transaction_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_account_transactions_match_idx`
ON `accounting_account_transactions` (`matching_status`, `booking_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `receipt_account_matches` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `receipt_upload_id` integer NOT NULL,
  `account_transaction_id` integer NOT NULL,
  `status` text NOT NULL DEFAULT 'proposed',
  `confidence_basis` text,
  `created_by` integer NOT NULL,
  `confirmed_by` integer,
  `confirmed_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_account_matches_pair_unique`
ON `receipt_account_matches` (`receipt_upload_id`, `account_transaction_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `receipt_account_matches_status_idx`
ON `receipt_account_matches` (`status`, `receipt_upload_id`);
--> statement-breakpoint
PRAGMA optimize;
