CREATE TABLE IF NOT EXISTS `cashbook_bot_pairings` (
  `id` text PRIMARY KEY NOT NULL,
  `code_hash` text NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `created_by` integer NOT NULL,
  `created_at` text NOT NULL,
  `expires_at` text NOT NULL,
  `claimed_at` text
);

CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_bot_pairings_code_unique`
  ON `cashbook_bot_pairings` (`code_hash`);
CREATE INDEX IF NOT EXISTS `cashbook_bot_pairings_status_idx`
  ON `cashbook_bot_pairings` (`status`, `expires_at`);

CREATE TABLE IF NOT EXISTS `cashbook_bot_devices` (
  `id` text PRIMARY KEY NOT NULL,
  `pairing_id` text NOT NULL,
  `name` text NOT NULL,
  `token_hash` text NOT NULL,
  `status` text DEFAULT 'active' NOT NULL,
  `paired_by` integer NOT NULL,
  `paired_at` text NOT NULL,
  `last_seen_at` text,
  `revoked_at` text
);

CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_bot_devices_pairing_unique`
  ON `cashbook_bot_devices` (`pairing_id`);
CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_bot_devices_token_unique`
  ON `cashbook_bot_devices` (`token_hash`);
CREATE INDEX IF NOT EXISTS `cashbook_bot_devices_status_idx`
  ON `cashbook_bot_devices` (`status`, `last_seen_at`);

ALTER TABLE `cashbook_handoff_batches` ADD COLUMN `claimed_by_device_id` text;
ALTER TABLE `cashbook_handoff_batches` ADD COLUMN `claim_idempotency_key` text;
ALTER TABLE `cashbook_handoff_batches` ADD COLUMN `lease_id` text;
ALTER TABLE `cashbook_handoff_batches` ADD COLUMN `lease_expires_at` text;
ALTER TABLE `cashbook_handoff_batches` ADD COLUMN `version` integer DEFAULT 1 NOT NULL;

ALTER TABLE `cashbook_handoff_items` ADD COLUMN `receipt_fingerprint` text;
ALTER TABLE `cashbook_handoff_items` ADD COLUMN `version` integer DEFAULT 1 NOT NULL;
ALTER TABLE `cashbook_handoff_items` ADD COLUMN `claimed_by_device_id` text;
ALTER TABLE `cashbook_handoff_items` ADD COLUMN `lease_id` text;
ALTER TABLE `cashbook_handoff_items` ADD COLUMN `lease_expires_at` text;

CREATE INDEX IF NOT EXISTS `cashbook_handoff_batches_device_idx`
  ON `cashbook_handoff_batches` (`claimed_by_device_id`, `status`, `lease_expires_at`);
CREATE INDEX IF NOT EXISTS `cashbook_handoff_items_device_idx`
  ON `cashbook_handoff_items` (`claimed_by_device_id`, `status`, `lease_expires_at`);
