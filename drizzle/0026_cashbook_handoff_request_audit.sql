CREATE TABLE IF NOT EXISTS `cashbook_handoff_request_audit` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `trace_id` text NOT NULL,
  `stage` text NOT NULL,
  `http_status` integer,
  `actor_user_id` integer NOT NULL,
  `client_version` text NOT NULL,
  `created_at` text NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS `cashbook_handoff_request_audit_trace_stage_unique`
  ON `cashbook_handoff_request_audit` (`trace_id`, `stage`);
CREATE INDEX IF NOT EXISTS `cashbook_handoff_request_audit_created_idx`
  ON `cashbook_handoff_request_audit` (`created_at`);
