ALTER TABLE `integration_connections` ADD COLUMN `retry_not_before` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `dropbox_document_inbox` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `dropbox_file_id` text NOT NULL,
  `source_path` text NOT NULL,
  `filename` text NOT NULL,
  `storage_key` text NOT NULL,
  `content_type` text,
  `size_bytes` integer,
  `modified_at` text,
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
CREATE UNIQUE INDEX IF NOT EXISTS `dropbox_document_inbox_file_idx`
ON `dropbox_document_inbox` (`dropbox_file_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `dropbox_document_inbox_storage_idx`
ON `dropbox_document_inbox` (`storage_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `dropbox_document_inbox_receipt_idx`
ON `dropbox_document_inbox` (`receipt_upload_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `dropbox_document_inbox_assignment_idx`
ON `dropbox_document_inbox` (`assignment_status`, `company`, `modified_at`);
--> statement-breakpoint
PRAGMA optimize;
