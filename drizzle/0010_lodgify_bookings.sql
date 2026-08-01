CREATE TABLE IF NOT EXISTS `lodgify_bookings` (
  `id` text PRIMARY KEY NOT NULL,
  `property_name` text,
  `guest_name` text,
  `check_in` text,
  `check_out` text,
  `status` text,
  `total_amount_cents` integer,
  `currency` text NOT NULL DEFAULT 'EUR',
  `updated_at` text NOT NULL,
  `synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `lodgify_bookings_check_out_idx` ON `lodgify_bookings` (`check_out`, `check_in`);
