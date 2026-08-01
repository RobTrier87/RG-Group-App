ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `attachment_count` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `attachments_imported` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `getmyinvoices_attachments` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `document_inbox_id` integer NOT NULL,
  `external_attachment_id` text NOT NULL,
  `filename` text NOT NULL,
  `storage_key` text NOT NULL,
  `content_type` text,
  `size_bytes` integer NOT NULL,
  `content_hash` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `getmyinvoices_attachments_external_unique`
ON `getmyinvoices_attachments` (`document_inbox_id`, `external_attachment_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `getmyinvoices_attachments_storage_unique`
ON `getmyinvoices_attachments` (`storage_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `getmyinvoices_attachments_document_idx`
ON `getmyinvoices_attachments` (`document_inbox_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `getmyinvoices_import_state` (
  `id` integer PRIMARY KEY NOT NULL,
  `status` text NOT NULL DEFAULT 'idle',
  `current_page` integer NOT NULL DEFAULT 1,
  `max_pages` integer,
  `total_documents` integer,
  `processed_documents` integer NOT NULL DEFAULT 0,
  `imported_documents` integer NOT NULL DEFAULT 0,
  `imported_attachments` integer NOT NULL DEFAULT 0,
  `duplicate_documents` integer NOT NULL DEFAULT 0,
  `review_documents` integer NOT NULL DEFAULT 0,
  `retry_not_before` text,
  `last_error` text,
  `started_at` text,
  `completed_at` text,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `getmyinvoices_document_inbox_attachments_idx`
ON `getmyinvoices_document_inbox` (`attachments_imported`, `attachment_count`)
WHERE `attachments_imported` < `attachment_count`;
--> statement-breakpoint
PRAGMA optimize;
