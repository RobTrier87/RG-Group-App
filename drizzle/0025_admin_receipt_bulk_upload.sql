-- Admin-only receipt bulk uploads. The persist-free review remains in the
-- browser; these rows are created only after explicit batch confirmation.
CREATE TABLE IF NOT EXISTS `receipt_bulk_upload_batches` (
  `id` text PRIMARY KEY NOT NULL,
  `manifest_hash` text NOT NULL,
  `status` text NOT NULL DEFAULT 'ready',
  `total_items` integer NOT NULL CHECK (`total_items` BETWEEN 1 AND 50),
  `stored_items` integer NOT NULL DEFAULT 0,
  `failed_items` integer NOT NULL DEFAULT 0,
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE TABLE IF NOT EXISTS `receipt_bulk_upload_items` (
  `id` text PRIMARY KEY NOT NULL,
  `batch_id` text NOT NULL,
  `position` integer NOT NULL,
  `idempotency_key` text NOT NULL,
  `source_filename` text NOT NULL,
  `canonical_filename` text NOT NULL,
  `content_sha256` text NOT NULL,
  `company` text NOT NULL CHECK (`company` IN ('Restaurant', 'Apartments', 'Buchhaltung')),
  `receipt_kind` text NOT NULL DEFAULT 'business' CHECK (`receipt_kind` IN ('business', 'private')),
  `payment_method` text NOT NULL CHECK (`payment_method` IN ('cash', 'bank_transfer', 'debit_card', 'credit_card')),
  `receipt_date` text NOT NULL,
  `vendor` text NOT NULL,
  `gross_amount_cents` integer NOT NULL CHECK (`gross_amount_cents` >= 0),
  `canonical_source_type` text NOT NULL CHECK (`canonical_source_type` IN ('existing_pdf', 'scanned_images')),
  `source_filenames` text NOT NULL,
  `canonical_page_count` integer NOT NULL CHECK (`canonical_page_count` BETWEEN 1 AND 25),
  `scan_quality_status` text NOT NULL CHECK (`scan_quality_status` = 'passed'),
  `status` text NOT NULL DEFAULT 'ready' CHECK (`status` IN ('ready', 'uploading', 'stored', 'failed', 'duplicate')),
  `receipt_upload_id` integer,
  `last_error` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`batch_id`) REFERENCES `receipt_bulk_upload_batches`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`receipt_upload_id`) REFERENCES `receipt_uploads`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE UNIQUE INDEX IF NOT EXISTS `receipt_bulk_upload_items_idempotency_unique`
  ON `receipt_bulk_upload_items` (`idempotency_key`);
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_bulk_upload_items_batch_position_unique`
  ON `receipt_bulk_upload_items` (`batch_id`, `position`);
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_bulk_upload_items_receipt_unique`
  ON `receipt_bulk_upload_items` (`receipt_upload_id`)
  WHERE `receipt_upload_id` IS NOT NULL;
CREATE INDEX IF NOT EXISTS `receipt_bulk_upload_items_batch_status_idx`
  ON `receipt_bulk_upload_items` (`batch_id`, `status`, `position`);

ALTER TABLE `receipt_uploads` ADD COLUMN `bulk_batch_id` text;
ALTER TABLE `receipt_uploads` ADD COLUMN `bulk_item_id` text;
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_uploads_bulk_item_unique`
  ON `receipt_uploads` (`bulk_item_id`)
  WHERE `bulk_item_id` IS NOT NULL;
CREATE INDEX IF NOT EXISTS `receipt_uploads_bulk_batch_idx`
  ON `receipt_uploads` (`bulk_batch_id`, `receipt_date`, `id`);

PRAGMA optimize;
