-- New uploads use a normalized SW working PDF while exact source bytes remain
-- separately protected. Existing receipts stay marked legacy and are not
-- rewritten or backfilled.
ALTER TABLE `receipt_uploads` ADD COLUMN `working_copy_version` text NOT NULL DEFAULT 'legacy';
ALTER TABLE `receipt_uploads` ADD COLUMN `ocr_text_status` text NOT NULL DEFAULT 'legacy';

CREATE TABLE `receipt_original_sources` (
  `id` text PRIMARY KEY NOT NULL,
  `receipt_upload_id` integer,
  `storage_key` text NOT NULL UNIQUE,
  `source_filename` text NOT NULL,
  `original_filename` text NOT NULL,
  `content_type` text NOT NULL,
  `size_bytes` integer NOT NULL CHECK (`size_bytes` > 0 AND `size_bytes` <= 26214400),
  `content_sha256` text NOT NULL CHECK (length(`content_sha256`) = 64),
  `position` integer NOT NULL CHECK (`position` >= 0 AND `position` < 25),
  `uploaded_by` integer NOT NULL,
  `source_provider` text NOT NULL DEFAULT 'direct_upload' CHECK (`source_provider` IN ('direct_upload', 'dropbox', 'getmyinvoices')),
  `status` text NOT NULL DEFAULT 'staged' CHECK (`status` IN ('staged', 'attached')),
  `expires_at` text,
  `attached_at` text,
  `created_at` text NOT NULL,
  FOREIGN KEY (`receipt_upload_id`) REFERENCES `receipt_uploads`(`id`) ON DELETE CASCADE
);

CREATE INDEX `receipt_original_sources_receipt_idx`
  ON `receipt_original_sources` (`receipt_upload_id`, `position`);
CREATE INDEX `receipt_original_sources_staging_idx`
  ON `receipt_original_sources` (`uploaded_by`, `status`, `content_sha256`, `source_filename`, `position`, `expires_at`);
CREATE INDEX `receipt_uploads_working_copy_idx`
  ON `receipt_uploads` (`working_copy_version`, `ocr_text_status`, `created_at`);

PRAGMA optimize;
