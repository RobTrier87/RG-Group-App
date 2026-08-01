CREATE TABLE IF NOT EXISTS `receipt_uploads` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `storage_key` text NOT NULL,
  `filename` text NOT NULL,
  `content_type` text NOT NULL,
  `size_bytes` integer NOT NULL,
  `company` text NOT NULL,
  `receipt_date` text,
  `vendor` text,
  `gross_amount_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `extraction_status` text NOT NULL DEFAULT 'review',
  `uploaded_by` integer NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_uploads_storage_key_idx` ON `receipt_uploads` (`storage_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `receipt_uploads_company_date_idx` ON `receipt_uploads` (`company`, `receipt_date`, `created_at`);
