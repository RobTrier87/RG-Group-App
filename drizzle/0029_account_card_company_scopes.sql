-- Company-scoped Konto & Karte evidence documents. This migration is purely
-- additive: no existing receipt, account transaction or source is reassigned.
ALTER TABLE `receipt_original_sources` ADD COLUMN `account_card_document_id` text;

CREATE TABLE `account_card_documents` (
  `id` text PRIMARY KEY NOT NULL,
  `company` text NOT NULL CHECK (`company` IN ('Restaurant', 'Apartments')),
  `document_kind` text NOT NULL CHECK (`document_kind` IN ('account_statement', 'credit_card_statement', 'online_transfer_document')),
  `storage_key` text NOT NULL UNIQUE,
  `filename` text NOT NULL,
  `content_type` text NOT NULL DEFAULT 'application/pdf' CHECK (`content_type` = 'application/pdf'),
  `size_bytes` integer NOT NULL CHECK (`size_bytes` > 0 AND `size_bytes` <= 26214400),
  `content_sha256` text NOT NULL UNIQUE CHECK (length(`content_sha256`) = 64),
  `document_date` text,
  `period_start` text,
  `period_end` text,
  `description` text NOT NULL,
  `extraction_status` text NOT NULL DEFAULT 'review' CHECK (`extraction_status` IN ('complete', 'review')),
  `source_filenames` text NOT NULL,
  `canonical_page_count` integer NOT NULL CHECK (`canonical_page_count` > 0 AND `canonical_page_count` <= 25),
  `scan_quality_status` text NOT NULL DEFAULT 'passed' CHECK (`scan_quality_status` = 'passed'),
  `working_copy_version` text NOT NULL DEFAULT 'sw-v2' CHECK (`working_copy_version` = 'sw-v2'),
  `ocr_text_status` text NOT NULL DEFAULT 'present' CHECK (`ocr_text_status` = 'present'),
  `uploaded_by` integer NOT NULL,
  `uploader_display_name_snapshot` text NOT NULL,
  `created_at` text NOT NULL
);

CREATE INDEX `account_card_documents_company_date_idx`
  ON `account_card_documents` (`company`, `document_date`, `created_at`);
CREATE INDEX `account_card_documents_company_kind_idx`
  ON `account_card_documents` (`company`, `document_kind`, `created_at`);
CREATE INDEX `receipt_original_sources_account_card_document_idx`
  ON `receipt_original_sources` (`account_card_document_id`, `position`);

PRAGMA optimize;
