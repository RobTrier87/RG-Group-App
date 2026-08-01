-- Additive RBAC/accounting metadata. Existing receipts remain business records;
-- their uploader snapshots intentionally stay NULL and render as Systemimport
-- or Unbekannt instead of guessing a historical display name.
ALTER TABLE `users` ADD COLUMN `business_unit` text;

UPDATE `users` SET `business_unit` = 'Restaurant'
WHERE `role` = 'employee' AND `username` IN ('moritz', 'barbara', 'natalie');

UPDATE `users` SET `business_unit` = 'Apartments'
WHERE `role` = 'cleaning' AND `username` IN ('carmen', 'kremena');

ALTER TABLE `receipt_uploads` ADD COLUMN `receipt_kind` text NOT NULL DEFAULT 'business';
ALTER TABLE `receipt_uploads` ADD COLUMN `uploader_display_name_snapshot` text;

CREATE INDEX IF NOT EXISTS `receipt_uploads_kind_stream_idx`
  ON `receipt_uploads` (`receipt_kind`, `document_stream`, `receipt_date`);
CREATE INDEX IF NOT EXISTS `users_business_unit_idx`
  ON `users` (`business_unit`, `role`, `active`);
