-- Company-scoped, encrypted account-connection storage. This migration is
-- additive only: existing transactions, receipts and documents are untouched.
CREATE TABLE IF NOT EXISTS `accounting_account_connections` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL,
  `provider` text NOT NULL,
  `status` text NOT NULL DEFAULT 'not_configured',
  `account_label` text,
  `external_account_id` text,
  `scopes` text,
  `encrypted_secret` text,
  `sync_cursor` text,
  `last_synced_at` text,
  `retry_not_before` text,
  `last_error` text,
  `created_by` integer NOT NULL,
  `updated_at` text NOT NULL,
  CHECK ((`company` = 'Restaurant' AND `provider` = 'sumup')
    OR (`company` = 'Apartments' AND `provider` = 'sparkasse_open_banking'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_account_connections_company_provider_unique`
  ON `accounting_account_connections` (`company`, `provider`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_connection_audit` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `company` text NOT NULL CHECK (`company` IN ('Restaurant', 'Apartments')),
  `provider` text NOT NULL,
  `action` text NOT NULL,
  `outcome` text NOT NULL,
  `actor_user_id` integer NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_connection_audit_company_created_idx`
  ON `accounting_connection_audit` (`company`, `created_at`);
--> statement-breakpoint
PRAGMA optimize;
