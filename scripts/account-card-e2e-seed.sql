INSERT INTO users (id, username, display_name, role, password_hash, active, must_change_password, business_unit, created_at) VALUES
  (9001, 'account-card-admin', 'Synthetic Admin', 'admin', NULL, 1, 0, NULL, '2099-01-01T00:00:00.000Z'),
  (9002, 'account-card-employee', 'Synthetic Employee', 'employee', NULL, 1, 0, 'Restaurant', '2099-01-01T00:00:00.000Z');

INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES
  (9001, 'd97d06745f90d410a5ee9d96fbf12616ddb4d41e7d6bea688ce2b10aa8e00605', 9001, '2100-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'),
  (9002, '5eb3ff1abc5a63560d6db35443e92b7d80fc5c7ecffab9cc546bf03d00b33d21', 9002, '2100-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');

INSERT INTO accounting_monthly_sources
  (id, company, month, source_kind, filename, storage_key, source_hash, status, record_count, imported_by, imported_at, created_at)
VALUES
  (9001, 'Restaurant', '2099-07', 'sumup_account_csv', 'synthetic-robertinos.csv', 'synthetic/source/restaurant', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'reviewed', 1, 9001, '2099-08-01T00:00:00.000Z', '2099-08-01T00:00:00.000Z'),
  (9002, 'Apartments', '2099-07', 'bank_account_csv', 'synthetic-city.csv', 'synthetic/source/apartments', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'reviewed', 1, 9001, '2099-08-01T00:00:00.000Z', '2099-08-01T00:00:00.000Z');

INSERT INTO accounting_account_transactions
  (id, source_import_id, external_transaction_id, booking_date, reference, amount_cents, currency, direction, matching_status, created_at)
VALUES
  (9001, 9001, 'restaurant-tx', '2099-07-10', 'Synthetic Restaurant Payment', -1111, 'EUR', 'debit', 'waiting_for_complete_receipts', '2099-08-01T00:00:00.000Z'),
  (9002, 9002, 'apartments-tx', '2099-07-11', 'Synthetic Apartments Payment', -2222, 'EUR', 'debit', 'waiting_for_complete_receipts', '2099-08-01T00:00:00.000Z');

INSERT INTO receipt_uploads
  (id, storage_key, filename, content_type, size_bytes, content_sha256, company, receipt_kind, receipt_date, vendor, gross_amount_cents, currency, extraction_status, document_stream, payment_method, reconciliation_status, cashbook_status, uploaded_by, uploader_display_name_snapshot, canonical_source_type, source_filename_snapshot, canonical_page_count, scan_quality_status, canonicalized_at, working_copy_version, ocr_text_status, created_at)
VALUES
  (9001, 'synthetic/receipt/restaurant-card', 'restaurant-card.pdf', 'application/pdf', 100, 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'Restaurant', 'business', '2099-07-10', 'Restaurant Card Vendor', 1111, 'EUR', 'complete', 'account_card', 'debit_card', 'waiting_for_statement', 'not_applicable', 9001, 'Synthetic Admin', 'existing_pdf', '["restaurant-card.pdf"]', 1, 'passed', '2099-08-01T00:00:00.000Z', 'sw-v2', 'present', '2099-08-01T00:00:00.000Z'),
  (9002, 'synthetic/receipt/apartments-card', 'apartments-card.pdf', 'application/pdf', 100, 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', 'Apartments', 'business', '2099-07-11', 'Apartments Card Vendor', 2222, 'EUR', 'complete', 'account_card', 'credit_card', 'waiting_for_statement', 'not_applicable', 9001, 'Synthetic Admin', 'existing_pdf', '["apartments-card.pdf"]', 1, 'passed', '2099-08-01T00:00:00.000Z', 'sw-v2', 'present', '2099-08-01T00:00:00.000Z'),
  (9003, 'synthetic/receipt/restaurant-transfer', 'restaurant-transfer.pdf', 'application/pdf', 100, 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'Restaurant', 'business', '2099-07-12', 'Restaurant Transfer Vendor', 3333, 'EUR', 'complete', 'account_card', 'bank_transfer', 'waiting_for_statement', 'not_applicable', 9001, 'Synthetic Admin', 'existing_pdf', '["restaurant-transfer.pdf"]', 1, 'passed', '2099-08-01T00:00:00.000Z', 'sw-v2', 'present', '2099-08-01T00:00:00.000Z');
