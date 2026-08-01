import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const teamMembers = sqliteTable("team_members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  company: text("company").notNull(),
  role: text("role").notNull(),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  memberId: integer("member_id").notNull(),
  company: text("company").notNull(),
  title: text("title").notNull(),
  dueAt: text("due_at"),
  status: text("status").notNull().default("open"),
  createdAt: text("created_at").notNull(),
});

export const integrations = sqliteTable("integrations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull(),
  company: text("company").notNull(),
  status: text("status").notNull().default("disconnected"),
  createdAt: text("created_at").notNull(),
});

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  role: text("role").notNull(),
  businessUnit: text("business_unit"),
  passwordHash: text("password_hash"),
  active: integer("active", { mode: "boolean" }).notNull().default(false),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
});

export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  authorId: integer("author_id").notNull(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
});

export const chatRooms = sqliteTable("chat_rooms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  company: text("company"),
  createdBy: integer("created_by"),
  createdAt: text("created_at").notNull(),
});

export const chatRoomMembers = sqliteTable("chat_room_members", {
  roomId: integer("room_id").notNull(),
  userId: integer("user_id").notNull(),
  joinedAt: text("joined_at").notNull(),
});

export const roomMessages = sqliteTable("room_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  roomId: integer("room_id").notNull(),
  authorId: integer("author_id").notNull(),
  body: text("body").notNull(),
  attachmentKey: text("attachment_key"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
  attachmentSizeBytes: integer("attachment_size_bytes"),
  createdAt: text("created_at").notNull(),
});

export const roomReadStates = sqliteTable("room_read_states", {
  roomId: integer("room_id").notNull(),
  userId: integer("user_id").notNull(),
  lastReadMessageId: integer("last_read_message_id").notNull().default(0),
  lastReadAt: text("last_read_at").notNull(),
});

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  chatEnabled: integer("chat_enabled", { mode: "boolean" }).notNull().default(true),
  taskEnabled: integer("task_enabled", { mode: "boolean" }).notNull().default(true),
  sound: integer("sound", { mode: "boolean" }).notNull().default(true),
  vibration: integer("vibration", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const accountingTodos = sqliteTable("accounting_todos", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  body: text("body").notNull(),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  assignedUserId: integer("assigned_user_id"),
  dueAt: text("due_at"),
  newPushSentAt: text("new_push_sent_at"),
  duePushSentAt: text("due_push_sent_at"),
  completedBy: integer("completed_by"),
  completedAt: text("completed_at"),
  status: text("status").notNull().default("open"),
});

export const reminders = sqliteTable("reminders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  body: text("body").notNull(),
  recipientUserId: integer("recipient_user_id").notNull(),
  dueAt: text("due_at").notNull(),
  status: text("status").notNull().default("open"),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  duePushSentAt: text("due_push_sent_at"),
  completedBy: integer("completed_by"),
  completedAt: text("completed_at"),
});

export const receiptUploads = sqliteTable("receipt_uploads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  storageKey: text("storage_key").notNull().unique(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256"),
  company: text("company").notNull(),
  receiptKind: text("receipt_kind").notNull().default("business"),
  receiptDate: text("receipt_date"),
  vendor: text("vendor"),
  grossAmountCents: integer("gross_amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  extractionStatus: text("extraction_status").notNull().default("review"),
  // The payment method determines the protected accounting stream: cash
  // expenses are the only records allowed into the cashbook queue, while bank
  // transfers and card payments stay in the reconciliation stream.
  documentStream: text("document_stream").notNull().default("general"),
  paymentMethod: text("payment_method").notNull().default("unassigned"),
  reconciliationStatus: text("reconciliation_status").notNull().default("not_applicable"),
  cashbookStatus: text("cashbook_status").notNull().default("not_applicable"),
  uploadedBy: integer("uploaded_by").notNull(),
  uploaderDisplayNameSnapshot: text("uploader_display_name_snapshot"),
  canonicalSourceType: text("canonical_source_type").notNull().default("legacy"),
  sourceFilenameSnapshot: text("source_filename_snapshot"),
  canonicalPageCount: integer("canonical_page_count"),
  scanQualityStatus: text("scan_quality_status").notNull().default("legacy"),
  canonicalizedAt: text("canonicalized_at"),
  workingCopyVersion: text("working_copy_version").notNull().default("legacy"),
  ocrTextStatus: text("ocr_text_status").notNull().default("legacy"),
  bulkBatchId: text("bulk_batch_id"),
  bulkItemId: text("bulk_item_id").unique(),
  createdAt: text("created_at").notNull(),
});

// Exact source bytes are kept separately from the normalized accounting PDF.
// New records are staged only after the user confirms the upload and become
// attached to one receipt; the protected viewer continues to serve the working
// copy by default.
export const receiptOriginalSources = sqliteTable("receipt_original_sources", {
  id: text("id").primaryKey(),
  receiptUploadId: integer("receipt_upload_id"),
  accountCardDocumentId: text("account_card_document_id"),
  storageKey: text("storage_key").notNull().unique(),
  sourceFilename: text("source_filename").notNull(),
  originalFilename: text("original_filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull(),
  position: integer("position").notNull(),
  uploadedBy: integer("uploaded_by").notNull(),
  sourceProvider: text("source_provider").notNull().default("direct_upload"),
  status: text("status").notNull().default("staged"),
  expiresAt: text("expires_at"),
  attachedAt: text("attached_at"),
  createdAt: text("created_at").notNull(),
});

// Statements and account/card supporting documents are evidence sources, not
// expenses. Keeping them separate prevents them from entering receipt totals
// while retaining the same normalized working-copy and protected-source model.
export const accountCardDocuments = sqliteTable("account_card_documents", {
  id: text("id").primaryKey(),
  company: text("company").notNull(),
  documentKind: text("document_kind").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull().default("application/pdf"),
  sizeBytes: integer("size_bytes").notNull(),
  contentSha256: text("content_sha256").notNull().unique(),
  documentDate: text("document_date"),
  periodStart: text("period_start"),
  periodEnd: text("period_end"),
  description: text("description").notNull(),
  extractionStatus: text("extraction_status").notNull().default("review"),
  sourceFilenames: text("source_filenames").notNull(),
  canonicalPageCount: integer("canonical_page_count").notNull(),
  scanQualityStatus: text("scan_quality_status").notNull().default("passed"),
  workingCopyVersion: text("working_copy_version").notNull().default("sw-v2"),
  ocrTextStatus: text("ocr_text_status").notNull().default("present"),
  uploadedBy: integer("uploaded_by").notNull(),
  uploaderDisplayNameSnapshot: text("uploader_display_name_snapshot").notNull(),
  createdAt: text("created_at").notNull(),
});

// Account credentials are kept outside the generic integration table because
// the company/provider pair is an authorization boundary. Application code
// must never fall back to another company's connection.
export const accountingAccountConnections = sqliteTable("accounting_account_connections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  provider: text("provider").notNull(),
  status: text("status").notNull().default("not_configured"),
  accountLabel: text("account_label"),
  externalAccountId: text("external_account_id"),
  scopes: text("scopes"),
  encryptedSecret: text("encrypted_secret"),
  syncCursor: text("sync_cursor"),
  lastSyncedAt: text("last_synced_at"),
  retryNotBefore: text("retry_not_before"),
  lastError: text("last_error"),
  createdBy: integer("created_by").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Audit events deliberately contain no key fingerprint, key suffix, request
// payload or upstream response body.
export const accountingConnectionAudit = sqliteTable("accounting_connection_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  provider: text("provider").notNull(),
  action: text("action").notNull(),
  outcome: text("outcome").notNull(),
  actorUserId: integer("actor_user_id").notNull(),
  createdAt: text("created_at").notNull(),
});

// A bulk preview stays entirely in the administrator's browser. These rows
// are created only after the explicit confirmation and make every subsequent
// per-file upload retryable without creating a second receipt.
export const receiptBulkUploadBatches = sqliteTable("receipt_bulk_upload_batches", {
  id: text("id").primaryKey(),
  manifestHash: text("manifest_hash").notNull(),
  status: text("status").notNull().default("ready"),
  totalItems: integer("total_items").notNull(),
  storedItems: integer("stored_items").notNull().default(0),
  failedItems: integer("failed_items").notNull().default(0),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const receiptBulkUploadItems = sqliteTable("receipt_bulk_upload_items", {
  id: text("id").primaryKey(),
  batchId: text("batch_id").notNull(),
  position: integer("position").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  sourceFilename: text("source_filename").notNull(),
  canonicalFilename: text("canonical_filename").notNull(),
  contentSha256: text("content_sha256").notNull(),
  company: text("company").notNull(),
  receiptKind: text("receipt_kind").notNull().default("business"),
  paymentMethod: text("payment_method").notNull(),
  receiptDate: text("receipt_date").notNull(),
  vendor: text("vendor").notNull(),
  grossAmountCents: integer("gross_amount_cents").notNull(),
  canonicalSourceType: text("canonical_source_type").notNull(),
  sourceFilenames: text("source_filenames").notNull(),
  canonicalPageCount: integer("canonical_page_count").notNull(),
  scanQualityStatus: text("scan_quality_status").notNull(),
  status: text("status").notNull().default("ready"),
  receiptUploadId: integer("receipt_upload_id").unique(),
  lastError: text("last_error"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// A receipt is copied here only when the uploader explicitly marked it as a
// cash expense. The local Mac helper will later consume this queue in dry-run
// mode first; it never receives all accounting receipts.
export const cashbookQueue = sqliteTable("cashbook_queue", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  receiptUploadId: integer("receipt_upload_id").notNull().unique(),
  company: text("company").notNull(),
  receiptDate: text("receipt_date"),
  vendor: text("vendor"),
  purpose: text("purpose"),
  amountCents: integer("amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  status: text("status").notNull().default("needs_review"),
  helperDeviceId: text("helper_device_id"),
  externalReference: text("external_reference"),
  lastError: text("last_error"),
  claimedAt: text("claimed_at"),
  dryRunAt: text("dry_run_at"),
  postedAt: text("posted_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Daily POS closings are a separate income source, not a receipt. A source
// hash, rather than the calendar date, prevents duplicates because more than
// one legitimate closing period may end on the same day.
export const posDailyClosures = sqliteTable("pos_daily_closures", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  businessDate: text("business_date").notNull(),
  cashCents: integer("cash_cents"),
  ecCardCents: integer("ec_card_cents"),
  voucherCents: integer("voucher_cents"),
  otherCardCents: integer("other_card_cents"),
  totalCents: integer("total_cents"),
  currency: text("currency").notNull().default("EUR"),
  sourceType: text("source_type").notNull().default("pending"),
  sourceStorageKey: text("source_storage_key"),
  sourceHash: text("source_hash"),
  sourceFilename: text("source_filename"),
  reportNumber: integer("report_number"),
  tipsCents: integer("tips_cents"),
  status: text("status").notNull().default("awaiting_source"),
  importedByDeviceId: text("imported_by_device_id"),
  importedAt: text("imported_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Monthly source files are kept separately from receipt expenses. Their hash
// is the immutable duplicate key, while the explicit aggregate columns keep
// the accounting overview auditable without relying on opaque JSON blobs.
export const accountingMonthlySources = sqliteTable("accounting_monthly_sources", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  month: text("month").notNull(),
  sourceKind: text("source_kind").notNull(),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").notNull(),
  sourceHash: text("source_hash").notNull().unique(),
  status: text("status").notNull().default("review_required"),
  recordCount: integer("record_count"),
  auxiliaryCount: integer("auxiliary_count"),
  grossCents: integer("gross_cents"),
  tipsCents: integer("tips_cents"),
  cashCents: integer("cash_cents"),
  cardCents: integer("card_cents"),
  externalCents: integer("external_cents"),
  voucherCents: integer("voucher_cents"),
  creditCents: integer("credit_cents"),
  debitCents: integer("debit_cents"),
  payoutCents: integer("payout_cents"),
  openingBalanceCents: integer("opening_balance_cents"),
  closingBalanceCents: integer("closing_balance_cents"),
  reconciliationDifferenceCents: integer("reconciliation_difference_cents"),
  note: text("note"),
  importedBy: integer("imported_by"),
  importedAt: text("imported_at"),
  createdAt: text("created_at").notNull(),
});

// The SumUp account activity is stored transaction by transaction for the
// later receipt reconciliation. Importing it does not create a receipt match.
export const accountingAccountTransactions = sqliteTable("accounting_account_transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceImportId: integer("source_import_id").notNull(),
  externalTransactionId: text("external_transaction_id").notNull(),
  bookingDate: text("booking_date").notNull(),
  reference: text("reference").notNull(),
  amountCents: integer("amount_cents").notNull(),
  availableBalanceCents: integer("available_balance_cents"),
  currency: text("currency").notNull().default("EUR"),
  direction: text("direction").notNull(),
  matchingStatus: text("matching_status").notNull().default("waiting_for_complete_receipts"),
  createdAt: text("created_at").notNull(),
});

// Matching is deliberately a separate confirmation step. No row is created
// during the July source import while the receipt population is incomplete.
export const receiptAccountMatches = sqliteTable("receipt_account_matches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  receiptUploadId: integer("receipt_upload_id").notNull(),
  accountTransactionId: integer("account_transaction_id").notNull(),
  status: text("status").notNull().default("proposed"),
  confidenceBasis: text("confidence_basis"),
  createdBy: integer("created_by").notNull(),
  confirmedBy: integer("confirmed_by"),
  confirmedAt: text("confirmed_at"),
  createdAt: text("created_at").notNull(),
});

// Successful receipt deletion is audited without retaining the deleted file.
// Protected/source-linked/booked receipts never reach this table because the
// server blocks them before any R2 or D1 mutation.
export const receiptDeletionAudit = sqliteTable("receipt_deletion_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  receiptUploadId: integer("receipt_upload_id").notNull(),
  filename: text("filename").notNull(),
  company: text("company").notNull(),
  grossAmountCents: integer("gross_amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  deletedBy: integer("deleted_by").notNull(),
  deletedAt: text("deleted_at").notNull(),
  reason: text("reason").notNull().default("admin_confirmed_unposted_receipt"),
});

// A confirmed opening balance is required before the app may display a
// calculated live cash balance. Missing data therefore stays visibly partial.
export const cashbookOpeningBalances = sqliteTable("cashbook_opening_balances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  balanceDate: text("balance_date").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("EUR"),
  status: text("status").notNull().default("review_required"),
  sourceReference: text("source_reference"),
  confirmedBy: integer("confirmed_by"),
  confirmedAt: text("confirmed_at"),
  createdAt: text("created_at").notNull(),
});

// Every explicit admin click creates one short-lived server-side task batch.
// A paired device pulls the task over HTTPS. The receipt remains ready until
// that device atomically claims it; only a claimed device result may book it.
export const cashbookHandoffBatches = sqliteTable("cashbook_handoff_batches", {
  id: text("id").primaryKey(),
  clientRequestId: text("client_request_id").notNull().unique(),
  nonceHash: text("nonce_hash").notNull().unique(),
  packageSignature: text("package_signature").notNull(),
  status: text("status").notNull().default("in_progress"),
  itemCount: integer("item_count").notNull(),
  totalAmountCents: integer("total_amount_cents").notNull(),
  currency: text("currency").notNull().default("EUR"),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  claimedByDeviceId: text("claimed_by_device_id"),
  claimIdempotencyKey: text("claim_idempotency_key"),
  leaseId: text("lease_id"),
  leaseExpiresAt: text("lease_expires_at"),
  version: integer("version").notNull().default(1),
  completedAt: text("completed_at"),
  cancelledAt: text("cancelled_at"),
});

export const cashbookHandoffItems = sqliteTable("cashbook_handoff_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  batchId: text("batch_id").notNull(),
  cashbookQueueId: integer("cashbook_queue_id").notNull(),
  receiptUploadId: integer("receipt_upload_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  receiptFingerprint: text("receipt_fingerprint"),
  version: integer("version").notNull().default(1),
  claimedByDeviceId: text("claimed_by_device_id"),
  leaseId: text("lease_id"),
  leaseExpiresAt: text("lease_expires_at"),
  status: text("status").notNull().default("in_progress"),
  externalReference: text("external_reference"),
  resultMessage: text("result_message"),
  startedAt: text("started_at").notNull(),
  completedAt: text("completed_at"),
});

export const cashbookBotPairings = sqliteTable("cashbook_bot_pairings", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  status: text("status").notNull().default("pending"),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  claimedAt: text("claimed_at"),
});

export const cashbookBotDevices = sqliteTable("cashbook_bot_devices", {
  id: text("id").primaryKey(),
  pairingId: text("pairing_id").notNull().unique(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  status: text("status").notNull().default("active"),
  pairedBy: integer("paired_by").notNull(),
  pairedAt: text("paired_at").notNull(),
  lastSeenAt: text("last_seen_at"),
  revokedAt: text("revoked_at"),
});

export const cashbookAuditEvents = sqliteTable("cashbook_audit_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cashbookQueueId: integer("cashbook_queue_id"),
  receiptUploadId: integer("receipt_upload_id").notNull(),
  batchId: text("batch_id"),
  eventType: text("event_type").notNull(),
  details: text("details"),
  actorUserId: integer("actor_user_id"),
  createdAt: text("created_at").notNull(),
});

export const cashbookHandoffRequestAudit = sqliteTable("cashbook_handoff_request_audit", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  traceId: text("trace_id").notNull(),
  stage: text("stage").notNull(),
  httpStatus: integer("http_status"),
  actorUserId: integer("actor_user_id").notNull(),
  clientVersion: text("client_version").notNull(),
  createdAt: text("created_at").notNull(),
});

export const assistantMessages = sqliteTable("assistant_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerId: integer("owner_id").notNull(),
  scope: text("scope").notNull(),
  author: text("author").notNull(),
  body: text("body").notNull(),
  attachmentKey: text("attachment_key"),
  attachmentName: text("attachment_name"),
  attachmentType: text("attachment_type"),
  attachmentSizeBytes: integer("attachment_size_bytes"),
  createdAt: text("created_at").notNull(),
});

export const assistantActionLog = sqliteTable("assistant_action_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  action: text("action").notNull(),
  summary: text("summary").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
});

export const integrationConnections = sqliteTable("integration_connections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull().unique(),
  status: text("status").notNull().default("not_configured"),
  accountLabel: text("account_label"),
  scopes: text("scopes"),
  encryptedSecret: text("encrypted_secret"),
  lastSyncedAt: text("last_synced_at"),
  retryNotBefore: text("retry_not_before"),
  lastError: text("last_error"),
  createdBy: integer("created_by").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Exactly one accounting document provider can be active. The initial
// undecided state keeps both Dropbox and GetMyInvoices in readiness-only mode
// until the administrator makes the later source decision explicitly.
export const accountingImportSettings = sqliteTable("accounting_import_settings", {
  id: integer("id").primaryKey(),
  activeProvider: text("active_provider").notNull().default("undecided"),
  decidedBy: integer("decided_by"),
  decidedAt: text("decided_at"),
  updatedAt: text("updated_at").notNull(),
});

// Dropbox remains one read-only connection to the shared "Roh im Pott"
// folder. Every file is staged separately and may enter accounting only after
// its company assignment is unambiguous or confirmed by an administrator.
export const dropboxDocumentInbox = sqliteTable("dropbox_document_inbox", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dropboxFileId: text("dropbox_file_id").notNull().unique(),
  sourcePath: text("source_path").notNull(),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  contentType: text("content_type"),
  sizeBytes: integer("size_bytes"),
  contentHash: text("content_hash"),
  modifiedAt: text("modified_at"),
  receiptDate: text("receipt_date"),
  vendor: text("vendor"),
  grossAmountCents: integer("gross_amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  extractionStatus: text("extraction_status").notNull().default("review"),
  company: text("company"),
  assignmentStatus: text("assignment_status").notNull().default("review_required"),
  assignmentReason: text("assignment_reason"),
  assignedBy: integer("assigned_by"),
  assignedAt: text("assigned_at"),
  receiptUploadId: integer("receipt_upload_id").unique(),
  importedAt: text("imported_at"),
  createdAt: text("created_at").notNull(),
});

// Hashes form the cross-provider duplicate boundary. A document exported from
// GetMyInvoices into Dropbox must still reach the review flow only once.
export const accountingDocumentFingerprints = sqliteTable("accounting_document_fingerprints", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sha256: text("sha256").notNull().unique(),
  canonicalProvider: text("canonical_provider").notNull(),
  canonicalStorageKey: text("canonical_storage_key").notNull(),
  receiptUploadId: integer("receipt_upload_id"),
  createdAt: text("created_at").notNull(),
});

// GetMyInvoices is prepared as a second, independent read source. No row is
// created until the administrator later chooses this provider and starts a
// controlled preview import.
export const getMyInvoicesDocumentInbox = sqliteTable("getmyinvoices_document_inbox", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  externalDocumentId: text("external_document_id").notNull().unique(),
  externalCompanyId: text("external_company_id"),
  externalCompanyName: text("external_company_name"),
  documentType: text("document_type"),
  sourceUpdatedAt: text("source_updated_at"),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").unique(),
  contentType: text("content_type"),
  sizeBytes: integer("size_bytes"),
  contentHash: text("content_hash"),
  receiptDate: text("receipt_date"),
  vendor: text("vendor"),
  grossAmountCents: integer("gross_amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  extractionStatus: text("extraction_status").notNull().default("review"),
  company: text("company"),
  assignmentStatus: text("assignment_status").notNull().default("review_required"),
  assignmentReason: text("assignment_reason"),
  recipientName: text("recipient_name"),
  customerReference: text("customer_reference"),
  contractReference: text("contract_reference"),
  recipientAddress: text("recipient_address"),
  recipientVatId: text("recipient_vat_id"),
  matchedRuleId: integer("matched_rule_id"),
  assignedBy: integer("assigned_by"),
  assignedAt: text("assigned_at"),
  receiptUploadId: integer("receipt_upload_id").unique(),
  attachmentCount: integer("attachment_count").notNull().default(0),
  attachmentsImported: integer("attachments_imported").notNull().default(0),
  importedAt: text("imported_at"),
  createdAt: text("created_at").notNull(),
});

// A rule is learned only from an explicit administrator confirmation. It may
// pre-assign the company of a future document, but it never posts a receipt,
// selects a payment method or creates an account match.
export const accountingCompanyAssignmentRules = sqliteTable("accounting_company_assignment_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  supplierRaw: text("supplier_raw").notNull(),
  supplierNormalized: text("supplier_normalized").notNull(),
  recipientRaw: text("recipient_raw"),
  recipientNormalized: text("recipient_normalized"),
  customerReferenceRaw: text("customer_reference_raw"),
  customerReferenceNormalized: text("customer_reference_normalized"),
  contractReferenceRaw: text("contract_reference_raw"),
  contractReferenceNormalized: text("contract_reference_normalized"),
  recipientAddressRaw: text("recipient_address_raw"),
  recipientAddressNormalized: text("recipient_address_normalized"),
  recipientVatIdRaw: text("recipient_vat_id_raw"),
  recipientVatIdNormalized: text("recipient_vat_id_normalized"),
  matchKey: text("match_key").notNull(),
  status: text("status").notNull().default("active"),
  confidenceBasis: text("confidence_basis").notNull(),
  sourceProvider: text("source_provider").notNull(),
  sourceDocumentId: text("source_document_id"),
  sourceFilename: text("source_filename"),
  confirmedBy: integer("confirmed_by").notNull(),
  confirmedAt: text("confirmed_at").notNull(),
  deactivatedBy: integer("deactivated_by"),
  deactivatedAt: text("deactivated_at"),
  deletedBy: integer("deleted_by"),
  deletedAt: text("deleted_at"),
  lastMatchedAt: text("last_matched_at"),
  matchCount: integer("match_count").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const getMyInvoicesAttachments = sqliteTable("getmyinvoices_attachments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  documentInboxId: integer("document_inbox_id").notNull(),
  externalAttachmentId: text("external_attachment_id").notNull(),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  contentType: text("content_type"),
  sizeBytes: integer("size_bytes").notNull(),
  contentHash: text("content_hash").notNull(),
  createdAt: text("created_at").notNull(),
});

export const getMyInvoicesImportState = sqliteTable("getmyinvoices_import_state", {
  id: integer("id").primaryKey(),
  status: text("status").notNull().default("idle"),
  currentPage: integer("current_page").notNull().default(1),
  maxPages: integer("max_pages"),
  totalDocuments: integer("total_documents"),
  processedDocuments: integer("processed_documents").notNull().default(0),
  importedDocuments: integer("imported_documents").notNull().default(0),
  importedAttachments: integer("imported_attachments").notNull().default(0),
  duplicateDocuments: integer("duplicate_documents").notNull().default(0),
  reviewDocuments: integer("review_documents").notNull().default(0),
  retryNotBefore: text("retry_not_before"),
  lastError: text("last_error"),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  updatedAt: text("updated_at").notNull(),
});

export const integrationOauthStates = sqliteTable("integration_oauth_states", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull(),
  state: text("state").notNull().unique(),
  userId: integer("user_id").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
});

export const lodgifyBookings = sqliteTable("lodgify_bookings", {
  id: text("id").primaryKey(),
  propertyName: text("property_name"),
  guestName: text("guest_name"),
  checkIn: text("check_in"),
  checkOut: text("check_out"),
  status: text("status"),
  totalAmountCents: integer("total_amount_cents"),
  currency: text("currency").notNull().default("EUR"),
  updatedAt: text("updated_at").notNull(),
  syncedAt: text("synced_at").notNull(),
});

export const teamGoals = sqliteTable("team_goals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  company: text("company").notNull(),
  scope: text("scope").notNull(),
  target: text("target").notNull(),
  note: text("note"),
  createdBy: integer("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
});

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  userId: integer("user_id").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
});

export const setupTokens = sqliteTable("setup_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tokenHash: text("token_hash").notNull().unique(),
  username: text("username").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull(),
});
