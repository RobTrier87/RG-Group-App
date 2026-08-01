ALTER TABLE `dropbox_document_inbox` ADD COLUMN `content_hash` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `dropbox_document_inbox_content_hash_idx`
ON `dropbox_document_inbox` (`content_hash`)
WHERE `content_hash` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_document_fingerprints` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `sha256` text NOT NULL,
  `canonical_provider` text NOT NULL,
  `canonical_storage_key` text NOT NULL,
  `receipt_upload_id` integer,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_document_fingerprints_sha256_unique`
ON `accounting_document_fingerprints` (`sha256`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_document_fingerprints_receipt_idx`
ON `accounting_document_fingerprints` (`receipt_upload_id`)
WHERE `receipt_upload_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `getmyinvoices_document_inbox` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `external_document_id` text NOT NULL,
  `external_company_id` text,
  `external_company_name` text,
  `document_type` text,
  `source_updated_at` text,
  `filename` text NOT NULL,
  `storage_key` text,
  `content_type` text,
  `size_bytes` integer,
  `content_hash` text,
  `receipt_date` text,
  `vendor` text,
  `gross_amount_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `extraction_status` text NOT NULL DEFAULT 'review',
  `company` text,
  `assignment_status` text NOT NULL DEFAULT 'review_required',
  `assignment_reason` text,
  `assigned_by` integer,
  `assigned_at` text,
  `receipt_upload_id` integer,
  `imported_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `getmyinvoices_document_inbox_external_unique`
ON `getmyinvoices_document_inbox` (`external_document_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `getmyinvoices_document_inbox_storage_unique`
ON `getmyinvoices_document_inbox` (`storage_key`)
WHERE `storage_key` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `getmyinvoices_document_inbox_receipt_unique`
ON `getmyinvoices_document_inbox` (`receipt_upload_id`)
WHERE `receipt_upload_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `getmyinvoices_document_inbox_review_idx`
ON `getmyinvoices_document_inbox` (`assignment_status`, `company`, `source_updated_at`);
--> statement-breakpoint
PRAGMA optimize;
