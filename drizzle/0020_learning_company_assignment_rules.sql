ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `recipient_name` text;
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `customer_reference` text;
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `contract_reference` text;
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `recipient_address` text;
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `recipient_vat_id` text;
ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `matched_rule_id` integer;

CREATE TABLE IF NOT EXISTS `accounting_company_assignment_rules` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `supplier_raw` text NOT NULL,
  `supplier_normalized` text NOT NULL,
  `recipient_raw` text,
  `recipient_normalized` text,
  `customer_reference_raw` text,
  `customer_reference_normalized` text,
  `contract_reference_raw` text,
  `contract_reference_normalized` text,
  `recipient_address_raw` text,
  `recipient_address_normalized` text,
  `recipient_vat_id_raw` text,
  `recipient_vat_id_normalized` text,
  `match_key` text NOT NULL,
  `status` text DEFAULT 'active' NOT NULL,
  `confidence_basis` text NOT NULL,
  `source_provider` text NOT NULL,
  `source_document_id` text,
  `source_filename` text,
  `confirmed_by` integer NOT NULL,
  `confirmed_at` text NOT NULL,
  `deactivated_by` integer,
  `deactivated_at` text,
  `deleted_by` integer,
  `deleted_at` text,
  `last_matched_at` text,
  `match_count` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE INDEX IF NOT EXISTS `company_assignment_rules_supplier_status_idx`
  ON `accounting_company_assignment_rules` (`supplier_normalized`, `status`);
CREATE INDEX IF NOT EXISTS `company_assignment_rules_status_confirmed_idx`
  ON `accounting_company_assignment_rules` (`status`, `confirmed_at`);
CREATE INDEX IF NOT EXISTS `company_assignment_rules_match_key_idx`
  ON `accounting_company_assignment_rules` (`match_key`, `company`);
CREATE INDEX IF NOT EXISTS `getmyinvoices_matched_rule_idx`
  ON `getmyinvoices_document_inbox` (`matched_rule_id`);

PRAGMA optimize;
