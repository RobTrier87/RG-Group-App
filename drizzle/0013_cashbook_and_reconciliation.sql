-- Existing uploads remain in the normal Beleg-Eingang. New streams are
-- deliberately separate so that cash expenses and bank/card-paid documents
-- cannot be accidentally reconciled or posted together.
ALTER TABLE `receipt_uploads` ADD COLUMN `document_stream` text NOT NULL DEFAULT 'general';
--> statement-breakpoint
ALTER TABLE `receipt_uploads` ADD COLUMN `payment_method` text NOT NULL DEFAULT 'unassigned';
--> statement-breakpoint
ALTER TABLE `receipt_uploads` ADD COLUMN `reconciliation_status` text NOT NULL DEFAULT 'not_applicable';
--> statement-breakpoint
ALTER TABLE `receipt_uploads` ADD COLUMN `cashbook_status` text NOT NULL DEFAULT 'not_applicable';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `receipt_uploads_stream_date_idx` ON `receipt_uploads` (`document_stream`, `receipt_date`, `created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cashbook_queue` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `receipt_upload_id` integer NOT NULL,
  `company` text NOT NULL,
  `receipt_date` text,
  `vendor` text,
  `purpose` text,
  `amount_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `status` text NOT NULL DEFAULT 'needs_review',
  `helper_device_id` text,
  `external_reference` text,
  `last_error` text,
  `claimed_at` text,
  `dry_run_at` text,
  `posted_at` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_queue_receipt_unique` ON `cashbook_queue` (`receipt_upload_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_queue_status_idx` ON `cashbook_queue` (`status`, `company`, `receipt_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `pos_daily_closures` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `business_date` text NOT NULL,
  `cash_cents` integer,
  `ec_card_cents` integer,
  `voucher_cents` integer,
  `other_card_cents` integer,
  `total_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `source_type` text NOT NULL DEFAULT 'pending',
  `source_storage_key` text,
  `source_hash` text,
  `status` text NOT NULL DEFAULT 'awaiting_source',
  `imported_by_device_id` text,
  `imported_at` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `pos_daily_closures_company_date_unique` ON `pos_daily_closures` (`company`, `business_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `pos_daily_closures_status_idx` ON `pos_daily_closures` (`status`, `company`, `business_date`);
