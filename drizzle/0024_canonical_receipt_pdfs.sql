-- Additive audit metadata for canonical receipt PDFs. Existing records remain
-- untouched and are explicitly marked legacy instead of claiming conversion.
ALTER TABLE `receipt_uploads` ADD COLUMN `canonical_source_type` text NOT NULL DEFAULT 'legacy';
ALTER TABLE `receipt_uploads` ADD COLUMN `source_filename_snapshot` text;
ALTER TABLE `receipt_uploads` ADD COLUMN `canonical_page_count` integer;
ALTER TABLE `receipt_uploads` ADD COLUMN `scan_quality_status` text NOT NULL DEFAULT 'legacy';
ALTER TABLE `receipt_uploads` ADD COLUMN `canonicalized_at` text;

CREATE INDEX IF NOT EXISTS `receipt_uploads_canonical_status_idx`
  ON `receipt_uploads` (`canonical_source_type`, `scan_quality_status`, `created_at`);
