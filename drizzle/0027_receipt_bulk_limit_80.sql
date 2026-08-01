-- Raise only the explicitly approved batch-count boundary from 50 to 80.
-- Existing batch/item metadata is copied byte-for-byte; receipt rows and files
-- are not touched. Both related tables are rebuilt together so D1 can keep its
-- foreign-key enforcement enabled throughout the migration.

CREATE TABLE `receipt_bulk_upload_batches_limit80` (
  `id` text PRIMARY KEY NOT NULL,
  `manifest_hash` text NOT NULL,
  `status` text NOT NULL DEFAULT 'ready',
  `total_items` integer NOT NULL CHECK (`total_items` BETWEEN 1 AND 80),
  `stored_items` integer NOT NULL DEFAULT 0,
  `failed_items` integer NOT NULL DEFAULT 0,
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE TABLE `receipt_bulk_upload_items_limit80` (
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
  FOREIGN KEY (`batch_id`) REFERENCES `receipt_bulk_upload_batches_limit80`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`receipt_upload_id`) REFERENCES `receipt_uploads`(`id`) ON UPDATE no action ON DELETE no action
);

INSERT INTO `receipt_bulk_upload_batches_limit80`
  (`id`, `manifest_hash`, `status`, `total_items`, `stored_items`, `failed_items`, `created_by`, `created_at`, `updated_at`)
SELECT `id`, `manifest_hash`, `status`, `total_items`, `stored_items`, `failed_items`, `created_by`, `created_at`, `updated_at`
FROM `receipt_bulk_upload_batches`;

INSERT INTO `receipt_bulk_upload_items_limit80`
  (`id`, `batch_id`, `position`, `idempotency_key`, `source_filename`, `canonical_filename`, `content_sha256`,
   `company`, `receipt_kind`, `payment_method`, `receipt_date`, `vendor`, `gross_amount_cents`,
   `canonical_source_type`, `source_filenames`, `canonical_page_count`, `scan_quality_status`,
   `status`, `receipt_upload_id`, `last_error`, `created_at`, `updated_at`)
SELECT `id`, `batch_id`, `position`, `idempotency_key`, `source_filename`, `canonical_filename`, `content_sha256`,
  `company`, `receipt_kind`, `payment_method`, `receipt_date`, `vendor`, `gross_amount_cents`,
  `canonical_source_type`, `source_filenames`, `canonical_page_count`, `scan_quality_status`,
  `status`, `receipt_upload_id`, `last_error`, `created_at`, `updated_at`
FROM `receipt_bulk_upload_items`;

DROP TABLE `receipt_bulk_upload_items`;
DROP TABLE `receipt_bulk_upload_batches`;
ALTER TABLE `receipt_bulk_upload_batches_limit80` RENAME TO `receipt_bulk_upload_batches`;
ALTER TABLE `receipt_bulk_upload_items_limit80` RENAME TO `receipt_bulk_upload_items`;

CREATE UNIQUE INDEX `receipt_bulk_upload_items_idempotency_unique`
  ON `receipt_bulk_upload_items` (`idempotency_key`);
CREATE UNIQUE INDEX `receipt_bulk_upload_items_batch_position_unique`
  ON `receipt_bulk_upload_items` (`batch_id`, `position`);
CREATE UNIQUE INDEX `receipt_bulk_upload_items_receipt_unique`
  ON `receipt_bulk_upload_items` (`receipt_upload_id`)
  WHERE `receipt_upload_id` IS NOT NULL;
CREATE INDEX `receipt_bulk_upload_items_batch_status_idx`
  ON `receipt_bulk_upload_items` (`batch_id`, `status`, `position`);

PRAGMA foreign_key_check;
PRAGMA optimize;
