-- Additive-only accounting safety migration. Existing receipt, SumUp and
-- GetMyInvoices rows are deliberately not updated or deleted.
ALTER TABLE `receipt_uploads` ADD COLUMN `content_sha256` text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_uploads_content_sha256_unique`
  ON `receipt_uploads` (`content_sha256`)
  WHERE `content_sha256` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_account_matches_transaction_active_unique`
  ON `receipt_account_matches` (`account_transaction_id`)
  WHERE `status` IN ('proposed', 'confirmed');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `receipt_account_matches_receipt_active_unique`
  ON `receipt_account_matches` (`receipt_upload_id`)
  WHERE `status` IN ('proposed', 'confirmed');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `receipt_deletion_audit` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `receipt_upload_id` integer NOT NULL,
  `filename` text NOT NULL,
  `company` text NOT NULL,
  `gross_amount_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `deleted_by` integer NOT NULL,
  `deleted_at` text NOT NULL,
  `reason` text NOT NULL DEFAULT 'admin_confirmed_unposted_receipt'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `receipt_deletion_audit_receipt_idx`
  ON `receipt_deletion_audit` (`receipt_upload_id`, `deleted_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cashbook_opening_balances` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `balance_date` text NOT NULL,
  `amount_cents` integer NOT NULL,
  `currency` text NOT NULL DEFAULT 'EUR',
  `status` text NOT NULL DEFAULT 'review_required',
  `source_reference` text,
  `confirmed_by` integer,
  `confirmed_at` text,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_opening_balances_confirmed_idx`
  ON `cashbook_opening_balances` (`company`, `status`, `balance_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cashbook_handoff_batches` (
  `id` text PRIMARY KEY NOT NULL,
  `client_request_id` text NOT NULL,
  `nonce_hash` text NOT NULL,
  `package_signature` text NOT NULL,
  `status` text NOT NULL DEFAULT 'in_progress',
  `item_count` integer NOT NULL,
  `total_amount_cents` integer NOT NULL,
  `currency` text NOT NULL DEFAULT 'EUR',
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `expires_at` text NOT NULL,
  `completed_at` text,
  `cancelled_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_handoff_batches_client_unique`
  ON `cashbook_handoff_batches` (`client_request_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_handoff_batches_nonce_unique`
  ON `cashbook_handoff_batches` (`nonce_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_handoff_batches_status_idx`
  ON `cashbook_handoff_batches` (`status`, `expires_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cashbook_handoff_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `batch_id` text NOT NULL,
  `cashbook_queue_id` integer NOT NULL,
  `receipt_upload_id` integer NOT NULL,
  `idempotency_key` text NOT NULL,
  `status` text NOT NULL DEFAULT 'in_progress',
  `external_reference` text,
  `result_message` text,
  `started_at` text NOT NULL,
  `completed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_handoff_items_idempotency_unique`
  ON `cashbook_handoff_items` (`idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_handoff_items_batch_queue_unique`
  ON `cashbook_handoff_items` (`batch_id`, `cashbook_queue_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_handoff_items_receipt_status_idx`
  ON `cashbook_handoff_items` (`receipt_upload_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cashbook_audit_events` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `cashbook_queue_id` integer,
  `receipt_upload_id` integer NOT NULL,
  `batch_id` text,
  `event_type` text NOT NULL,
  `details` text,
  `actor_user_id` integer,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_audit_events_receipt_idx`
  ON `cashbook_audit_events` (`receipt_upload_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cashbook_queue_receipt_date_order_idx`
  ON `cashbook_queue` (`receipt_date`, `updated_at`, `id`);
--> statement-breakpoint
PRAGMA optimize;
