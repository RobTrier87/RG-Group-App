import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("routes task and reminder push only through opt-in recipient rules", async () => {
  const [push, pushRoute, worker, wrangler, migration] = await Promise.all([
    read("db/push.ts"),
    read("app/api/push/route.ts"),
    read("worker/index.ts"),
    read("wrangler.json"),
    read("drizzle/0014_notifications_and_payment_methods.sql"),
  ]);

  assert.match(push, /eq\(pushSubscriptions\.taskEnabled,\s*true\)/);
  assert.match(push, /accountingRecipientIds\(todo\.assignedUserId,\s*todo\.createdBy\)/);
  assert.match(push, /isNull\(accountingTodos\.duePushSentAt\)/);
  assert.match(push, /isNull\(reminders\.duePushSentAt\)/);
  assert.match(push, /Eine relevante Aufgabe ist jetzt fällig/);
  assert.match(push, /Deine persönliche Erinnerung ist jetzt fällig/);
  assert.doesNotMatch(push, /testbenachrichtigung|test notification/i);

  assert.match(pushRoute, /chatEnabled/);
  assert.match(pushRoute, /taskEnabled/);
  assert.match(worker, /scheduled\(/);
  assert.deepEqual(JSON.parse(wrangler).triggers.crons, ["*/15 * * * *"]);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS `reminders`/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS `accounting_todos_due_idx`/);
});

test("enforces upload-only employee RBAC, fixed business units, receipt kind and uploader snapshots", async () => {
  const [page, route, receiptFile, cashbookRoute, accountCardRoute, monthlyRoute, handoffRoute, taskRoute, authMe, migration, dropboxDocuments, gmiDocuments] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/receipts/route.ts"),
    read("app/api/receipt-file/route.ts"),
    read("app/api/cashbook/route.ts"),
    read("app/api/accounting/account-card/route.ts"),
    read("app/api/accounting/monthly-summary/route.ts"),
    read("app/api/cashbook/handoff/route.ts"),
    read("app/api/cashbook/device/tasks/route.ts"),
    read("app/api/auth/me/route.ts"),
    read("drizzle/0023_employee_receipt_rbac.sql"),
    read("app/api/integrations/dropbox/documents/route.ts"),
    read("app/api/integrations/getmyinvoices/documents/route.ts"),
  ]);

  for (const label of ["Geschäftlich", "Privat", "Banküberweisung", "EC- / Debitkarte", "Visa / Kreditkarte", "Barzahlung"]) {
    assert.match(page, new RegExp(label.replace(/[/-]/g, "\\$&")));
  }
  const employeePortal = page.slice(page.indexOf("function EmployeePortal"), page.indexOf("function NataliePortal"));
  assert.match(page, /authUser && authUser\.role !== "admin"/);
  assert.match(employeePortal, /ReceiptUpload company=\{company\}/);
  assert.match(employeePortal, /Fest aus deinem Mitarbeiterkonto übernommen/);
  assert.doesNotMatch(employeePortal, /LiveTeamChat|workspace-switch|Meine Aufgaben|Monatliche|Kassenbuch|Archiv/);
  assert.match(page, /<option value="cash">Barzahlung<\/option><option value="debit_card">EC- \/ Debitkarte<\/option><option value="credit_card">Kreditkarte<\/option>/);
  assert.match(page, /Scanner-Vorschau vor Speicherung/);
  assert.match(page, /Geprüft speichern/);
  assert.match(page, /Datum auf Beleg/);
  assert.match(page, /Firma \/ Lieferant/);
  assert.match(page, /Bruttobetrag in EUR/);
  assert.match(page, /Geschäftlich · fest vorgegeben/);
  assert.match(page, /Nach dem Absenden kannst du den Beleg weder sehen, öffnen, ändern noch löschen/);
  assert.match(page, /local-receipt-preview/);
  assert.match(page, /Hochgeladen von: \{record\.uploadedBy\}/);
  assert.match(page, /Hochgeladen von: \{row\.uploadedBy \?\? "Unbekannt"\}/);
  assert.match(page, /unassigned: "Unbezahlt \/ offen"/);

  const extractionGate = route.indexOf('if (action === "extract")');
  const bucketWrite = route.indexOf("await bucket.put");
  assert.ok(extractionGate >= 0 && bucketWrite > extractionGate, "preview extraction must happen before any R2 persistence path");
  assert.match(route, /user\.role === "admin" \? company as ReceiptCompany : user\.businessUnit/);
  assert.match(route, /employeePaymentMethods = new Set<PaymentMethod>\(\["cash", "debit_card", "credit_card"\]\)/);
  assert.match(route, /user\.role !== "admin" && !employeePaymentMethods\.has\(paymentMethod\)/);
  assert.match(route, /user\.role === "admin" \? requestedReceiptKind \?\? "business" : "business"/);
  assert.match(route, /uploaderDisplayNameSnapshot: importSource \? "Systemimport" : user\.displayName\.trim\(\) \|\| user\.username/);
  assert.match(route, /user\.role === "admin" \? \{ record \} : \{ ok: true \}/);
  assert.match(route, /Beleglisten sind ausschließlich für Administratoren sichtbar/);
  assert.match(receiptFile, /user\.role !== "admin"/);
  assert.match(receiptFile, /Nur Administratoren dürfen Originalbelege öffnen oder herunterladen/);
  assert.match(authMe, /businessUnit: user\.businessUnit/);
  assert.match(route, /INSERT INTO cashbook_queue/);
  assert.match(route, /DELETE FROM cashbook_queue WHERE receipt_upload_id/);
  assert.match(route, /SET receipt_kind = 'private', document_stream = 'general'/);
  for (const protectedRoute of [cashbookRoute, accountCardRoute, monthlyRoute, handoffRoute]) assert.match(protectedRoute, /receiptUploads\.receiptKind, "business"/);
  assert.match(taskRoute, /ru\.receipt_kind = 'business'/);
  assert.match(dropboxDocuments, /uploaderDisplayNameSnapshot: "Systemimport"/);
  assert.match(gmiDocuments, /uploaderDisplayNameSnapshot: "Systemimport"/);
  assert.match(route, /ELSE 'Unbekannt'/);
  assert.match(migration, /ALTER TABLE `users` ADD COLUMN `business_unit`/);
  assert.match(migration, /'moritz', 'barbara', 'natalie'/);
  assert.match(migration, /'carmen', 'kremena'/);
  assert.match(migration, /ADD COLUMN `receipt_kind` text NOT NULL DEFAULT 'business'/);
  assert.match(migration, /ADD COLUMN `uploader_display_name_snapshot` text/);
  assert.doesNotMatch(migration, /UPDATE `receipt_uploads`|DELETE FROM `receipt_uploads`/);
});

test("normalizes every new PDF or image receipt, preserves protected sources and keeps viewing admin-only", async () => {
  const [page, scanner, route, sourceRoute, validator, fileRoute, schema, migration, sourceMigration, dropboxDocuments, gmiDocuments] = await Promise.all([
    read("app/page.tsx"),
    read("app/receipt-scanner.ts"),
    read("app/api/receipts/route.ts"),
    read("app/api/receipt-sources/route.ts"),
    read("db/canonical-receipt-pdf.ts"),
    read("app/api/receipt-file/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0024_canonical_receipt_pdfs.sql"),
    read("drizzle/0028_universal_sw_pdf_sources.sql"),
    read("app/api/integrations/dropbox/documents/route.ts"),
    read("app/api/integrations/getmyinvoices/documents/route.ts"),
  ]);
  for (const format of ["image/jpeg", "image/png", "image/heic", "image/webp"]) assert.match(page, new RegExp(format.replace("/", "\\/")));
  assert.match(page, /multiple accept=/);
  assert.match(page, /Weitere Seite scannen/);
  assert.match(page, /Scanner-Vorschau vor Speicherung/);
  assert.match(page, /createCanonicalReceipt/);
  assert.match(page, /ReceiptPreviewModal/);
  assert.match(page, /fetch\(`\/api\/receipt-file\?id=\$\{target\.id\}`/);
  assert.doesNotMatch(page, /window\.open\(`\/api\/receipt-file/);
  assert.match(scanner, /heic2any/);
  assert.match(scanner, /detectDocumentCorners/);
  assert.match(scanner, /perspectiveCorrect/);
  assert.match(scanner, /adaptiveBlackWhite/);
  assert.match(scanner, /pdfjs-dist\/legacy\/build\/pdf\.mjs/);
  assert.match(scanner, /renderPdfPages/);
  assert.match(scanner, /stageOriginalReceiptSources/);
  assert.match(scanner, /addOcrTextLayer/);
  assert.match(scanner, /pages\.every/);
  assert.match(scanner, /qualityStatus: issues\.length \? "review_required" : "passed"/);
  assert.match(route, /validateCanonicalReceiptPdf/);
  assert.match(route, /scanQualityStatus !== "passed"/);
  assert.match(route, /Die zuverlässige OCR-Textschicht fehlt/);
  assert.match(route, /requestedOriginalSourceIds\.length !== sourceNames\.length/);
  assert.match(route, /workingCopyVersion: canonicalPdf\.workingCopyVersion/);
  assert.match(route, /receiptOriginalSources/);
  assert.match(route, /const contentType = "application\/pdf"/);
  assert.doesNotMatch(route, /file\.type\.startsWith\("image\/"\)/);
  assert.match(validator, /\/JavaScript/);
  assert.match(fileRoute, /user\.role !== "admin"/);
  assert.match(fileRoute, /Cache-Control": "private, no-store/);
  assert.match(fileRoute, /Content-Disposition/);
  assert.match(fileRoute, /X-RG-Document-Variant/);
  assert.match(fileRoute, /eq\(receiptOriginalSources\.receiptUploadId, id\)/);
  assert.match(sourceRoute, /sourceProvider: "direct_upload"/);
  assert.match(sourceRoute, /contentSha256 !== declaredHash/);
  assert.match(sourceRoute, /status: "staged"/);
  assert.match(schema, /canonicalSourceType: text\("canonical_source_type"\)/);
  assert.match(schema, /scanQualityStatus: text\("scan_quality_status"\)/);
  assert.match(migration, /ADD COLUMN `canonical_source_type`/);
  assert.doesNotMatch(migration, /UPDATE `receipt_uploads`|DELETE FROM `receipt_uploads`/);
  assert.match(sourceMigration, /ADD COLUMN `working_copy_version`/);
  assert.match(sourceMigration, /CREATE TABLE `receipt_original_sources`/);
  assert.match(sourceMigration, /source_provider.*dropbox.*getmyinvoices/s);
  assert.doesNotMatch(sourceMigration, /UPDATE `receipt_uploads`|DELETE FROM `receipt_uploads`/);
  assert.match(page, /saveNormalizedImportedReceipt/);
  assert.match(page, /importProvider: input\.provider/);
  for (const importRoute of [dropboxDocuments, gmiDocuments]) {
    assert.match(importRoute, /alte Direkt-Speicherpfad ist gesperrt/);
  }
});

test("builds monthly company cards from reviewed receipts without double counting", async () => {
  const [page, route, css] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/accounting/monthly-summary/route.ts"),
    read("app/globals.css"),
  ]);

  assert.match(route, /eq\(receiptUploads\.extractionStatus,\s*"complete"\)/);
  assert.match(route, /const countedReceiptIds = new Set<number>\(\)/);
  assert.match(route, /countedReceiptIds\.has\(receipt\.id\)/);
  assert.match(route, /summaries\[business\]\.expenseCents \+= receipt\.grossAmountCents/);
  assert.match(route, /if \(!summaries\.Restaurant\.closureCount\) summaries\.Restaurant\.incomeCents = null/);
  assert.match(route, /balanceCents: summaries\.Restaurant\.incomeCents === null \? null/);

  assert.match(page, /Monatliche Einnahmen & Ausgaben/);
  assert.match(page, /City Apartments Trier GmbH/);
  assert.match(page, /Robertino’s Vinothek & Tapasbar/);
  assert.match(page, /Noch nicht angebunden/);
  assert.match(page, /Monatsergebnis vor Steuern/);
  assert.match(page, /jede Beleg-ID einmal/);
  assert.match(css, /\.monthly-flow-grid\{display:grid;grid-template-columns:repeat\(2/);
  assert.match(css, /@media\(max-width:430px\)\{\.monthly-flow-grid\{grid-template-columns:1fr\}\}/);
});

test("keeps July POS, SumUp sales and account activity auditable and unmatched", async () => {
  const [page, route, schema, migration, renderer] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/accounting/monthly-summary/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0016_monthly_sources_and_account_activity.sql"),
    read("scripts/render_robertinos_july_import_sql.py"),
  ]);

  assert.match(schema, /accountingMonthlySources = sqliteTable\("accounting_monthly_sources"/);
  assert.match(schema, /sourceHash: text\("source_hash"\)\.notNull\(\)\.unique\(\)/);
  assert.match(schema, /accountingAccountTransactions = sqliteTable\("accounting_account_transactions"/);
  assert.match(schema, /matchingStatus: text\("matching_status"\)\.notNull\(\)\.default\("waiting_for_complete_receipts"\)/);
  assert.match(schema, /receiptAccountMatches = sqliteTable\("receipt_account_matches"/);

  assert.match(migration, /pos_daily_closures_source_hash_unique/);
  assert.match(migration, /accounting_monthly_sources_hash_unique/);
  assert.match(migration, /accounting_account_transactions_source_id_unique/);
  assert.match(migration, /receipt_account_matches_pair_unique/);
  assert.match(route, /eq\(accountingMonthlySources\.status, "reviewed"\)/);
  assert.match(route, /receiptMatchingStatus:[\s\S]*waiting_for_complete_receipts/);

  assert.match(page, /Kassen- und SumUp-Unterlagen/);
  assert.match(page, /Belegabgleich wartet auf vollständigen Upload/);
  assert.match(page, /wird nicht zusätzlich zum Kassenumsatz addiert/);
  assert.match(page, /dadurch entsteht keine Doppelzählung/);
  assert.match(renderer, /receiptMatches": 0/);
  assert.match(renderer, /waiting_for_complete_receipts/);
  assert.doesNotMatch(renderer, /INSERT INTO receipt_account_matches/);
});

test("stages one reviewed Dropbox inbox and keeps OAuth/import manual", async () => {
  const [page, integrationRoute, callback, importRoute, documentsRoute, schema, migration, readme] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/integrations/route.ts"),
    read("app/api/integrations/dropbox/callback/route.ts"),
    read("app/api/integrations/dropbox/import/route.ts"),
    read("app/api/integrations/dropbox/documents/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0015_role_accounting_dropbox_lodgify.sql"),
    read("README.md"),
  ]);

  assert.match(integrationRoute, /DROPBOX_APP_KEY/);
  assert.match(integrationRoute, /DROPBOX_APP_SECRET/);
  assert.match(integrationRoute, /files\.metadata\.read files\.content\.read/);
  assert.doesNotMatch(integrationRoute, /account_info\.read/);
  assert.match(callback, /files\.metadata\.read,files\.content\.read/);
  assert.match(importRoute, /path: "\/Roh im Pott"/);
  assert.match(importRoute, /files\/list_folder\/continue/);
  assert.match(importRoute, /const existing = new Set/);
  assert.match(importRoute, /candidates\.slice\(0, maxFilesPerRun\)/);
  assert.match(importRoute, /assignmentStatus: suggestion\.status/);
  assert.doesNotMatch(importRoute, /insert\(receiptUploads\)/);

  assert.match(documentsRoute, /user\.role !== "admin"/);
  assert.match(documentsRoute, /payload\.action === "assign"/);
  assert.match(documentsRoute, /payload\.action === "save"/);
  assert.match(documentsRoute, /existing\.assignmentStatus !== "confirmed"/);
  assert.match(documentsRoute, /insert\(receiptUploads\)/);
  assert.match(documentsRoute, /onConflictDoNothing\(\{ target: receiptUploads\.storageKey \}\)/);
  assert.match(schema, /dropboxFileId: text\("dropbox_file_id"\)\.notNull\(\)\.unique\(\)/);
  assert.match(schema, /assignmentStatus: text\("assignment_status"\)\.notNull\(\)\.default\("review_required"\)/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS `dropbox_document_inbox_file_idx`/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS `dropbox_document_inbox_receipt_idx`/);
  assert.match(page, /Rohordner jetzt kontrolliert einlesen/);
  assert.match(page, /Geprüft als Beleg speichern/);
  assert.match(page, /Admin-Prüfung erforderlich/);
  assert.match(page, /GetMyInvoices öffnen/);
  assert.match(readme, /DROPBOX_APP_KEY/);
  assert.match(readme, /DROPBOX_APP_SECRET/);
  assert.match(readme, /site-creator-vinext-starter\.buchhaltung-rgiloy\.workers\.dev\/api\/integrations\/dropbox\/callback/);
});

test("imports GetMyInvoices completely through a rate-limited reviewed inbox with cross-provider dedupe", async () => {
  const [page, integrationRoute, getMyInvoicesImport, getMyInvoicesDocuments, getMyInvoicesFile, classification, dropboxImport, dropboxDocuments, schema, preparationMigration, sourceMigration, fullImportMigration, readme] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/integrations/route.ts"),
    read("app/api/integrations/getmyinvoices/import/route.ts"),
    read("app/api/integrations/getmyinvoices/documents/route.ts"),
    read("app/api/integrations/getmyinvoices/file/route.ts"),
    read("db/getmyinvoices-classification.ts"),
    read("app/api/integrations/dropbox/import/route.ts"),
    read("app/api/integrations/dropbox/documents/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0017_getmyinvoices_preparation.sql"),
    read("drizzle/0018_accounting_import_source_choice.sql"),
    read("drizzle/0019_getmyinvoices_full_import.sql"),
    read("README.md"),
  ]);

  assert.match(integrationRoute, /save_getmyinvoices_key/);
  assert.match(integrationRoute, /reset_getmyinvoices/);
  assert.match(integrationRoute, /activeProvider === "getmyinvoices"/);
  assert.match(integrationRoute, /encryptIntegrationSecret\(apiKey/);
  assert.match(integrationRoute, /https:\/\/api\.getmyinvoices\.com\/accounts\/v3\/apiStatus/);
  assert.match(integrationRoute, /"X-API-KEY": apiKey/);
  assert.match(integrationRoute, /"User-Agent": `RG-Group-Buchhaltung\/1\.0 G-\$\{accountId\}`/);
  assert.match(integrationRoute, /normalizeGetMyInvoicesAccountId/);
  assert.match(integrationRoute, /getMyInvoicesErrorDetail/);
  assert.match(integrationRoute, /Dokumente oder Dateien wurden nicht abgerufen/);
  assert.doesNotMatch(integrationRoute, /accounts\/v3\/documents/);
  assert.equal((integrationRoute.match(/fetch\("https:\/\/api\.getmyinvoices\.com/g) ?? []).length, 1);

  assert.match(schema, /accountingDocumentFingerprints = sqliteTable\("accounting_document_fingerprints"/);
  assert.match(schema, /getMyInvoicesDocumentInbox = sqliteTable\("getmyinvoices_document_inbox"/);
  assert.match(preparationMigration, /accounting_document_fingerprints_sha256_unique/);
  assert.match(preparationMigration, /getmyinvoices_document_inbox_external_unique/);
  assert.match(sourceMigration, /active_provider[^]*DEFAULT 'undecided'/);
  assert.match(integrationRoute, /choose_accounting_source/);
  assert.match(dropboxImport, /activeProvider !== "dropbox"/);
  assert.doesNotMatch(integrationRoute, /GETMYINVOICES_API_KEY/);
  assert.match(dropboxImport, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(dropboxImport, /onConflictDoNothing\(\{ target: accountingDocumentFingerprints\.sha256 \}\)/);
  assert.match(dropboxDocuments, /receiptUploadId: receipt\.id/);

  assert.match(getMyInvoicesImport, /user\.role !== "admin"/);
  assert.match(getMyInvoicesImport, /activeProvider !== "getmyinvoices"/);
  assert.match(getMyInvoicesImport, /searchParams\.set\("archivedFilter", "1"\)/);
  assert.match(getMyInvoicesImport, /searchParams\.set\("perPage", "100"\)/);
  assert.match(getMyInvoicesImport, /searchParams\.set\("pageNumber", String\(page\)\)/);
  assert.match(getMyInvoicesImport, /readableText=true&includeDocument=true/);
  assert.match(getMyInvoicesImport, /\/attachments/);
  assert.match(getMyInvoicesImport, /Retry-After/);
  assert.match(getMyInvoicesImport, /recommendedDelaySeconds: 25/);
  assert.match(getMyInvoicesImport, /accountingDocumentFingerprints\.sha256/);
  assert.match(getMyInvoicesImport, /buchhaltung\/getmyinvoices/);
  assert.match(getMyInvoicesImport, /attachment_failed/);
  assert.doesNotMatch(getMyInvoicesImport, /method:\s*"(POST|PATCH|PUT|DELETE)"/);
  assert.match(classification, /patisserie-gmbh/);
  assert.match(classification, /robertinos-tapasbar/);
  assert.match(classification, /city-apartments/);
  assert.match(classification, /admin-pruefung/);

  assert.match(getMyInvoicesDocuments, /user\.role !== "admin"/);
  assert.match(getMyInvoicesDocuments, /payload\.action === "assign"/);
  assert.match(getMyInvoicesDocuments, /payload\.action === "save"/);
  assert.match(getMyInvoicesDocuments, /assignmentStatus !== "confirmed"/);
  assert.match(getMyInvoicesDocuments, /insert\(receiptUploads\)/);
  assert.match(getMyInvoicesDocuments, /insert\(cashbookQueue\)/);
  assert.match(getMyInvoicesDocuments, /assignedStorageKey/);
  assert.match(getMyInvoicesFile, /user\.role !== "admin"/);
  assert.match(getMyInvoicesFile, /getMyInvoicesAttachments/);

  assert.match(schema, /getMyInvoicesAttachments = sqliteTable\("getmyinvoices_attachments"/);
  assert.match(schema, /getMyInvoicesImportState = sqliteTable\("getmyinvoices_import_state"/);
  assert.match(fullImportMigration, /ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `attachment_count`/);
  assert.match(fullImportMigration, /CREATE TABLE IF NOT EXISTS `getmyinvoices_attachments`/);
  assert.match(fullImportMigration, /CREATE TABLE IF NOT EXISTS `getmyinvoices_import_state`/);

  assert.match(page, /Noch keine führende Quelle ausgewählt/);
  assert.match(page, /accountingImportSource/);
  assert.match(page, /Ob Dropbox oder GetMyInvoices die führende Quelle wird/);
  assert.match(page, /keine Dokumente ändern, hochladen oder löschen/);
  assert.match(page, /GetMyInvoices-Kontonummer/);
  assert.match(page, /Kontonummer zuerst speichern/);
  assert.match(page, /autoComplete="new-password"/);
  assert.match(page, /className="masked-secret-input"/);
  assert.match(page, /type="text" className="masked-secret-input"/);
  assert.match(page, /event\.target\.value\.replace\(\/\[\^0-9-\]\/g, ""\)/);
  assert.match(page, /vorhandenen Bindestrich beibehalten/);
  assert.match(page, /GetMyInvoices zurücksetzen/);
  assert.match(page, /Alles vollständig übernehmen/);
  assert.match(page, /Gesamtimport fortsetzen/);
  assert.match(page, /Import pausieren/);
  assert.match(page, /Admin-Prüfung/);
  assert.match(page, /City Apartments Trier GmbH/);
  assert.match(page, /25/);
  assert.match(readme, /GetMyInvoices/);
});

test("learns company assignment only from explicit admin evidence and never auto-posts", async () => {
  const [schema, migration, learning, importRoute, documentsRoute, rulesRoute, page] = await Promise.all([
    read("db/schema.ts"),
    read("drizzle/0020_learning_company_assignment_rules.sql"),
    read("db/company-assignment-rules.ts"),
    read("app/api/integrations/getmyinvoices/import/route.ts"),
    read("app/api/integrations/getmyinvoices/documents/route.ts"),
    read("app/api/integrations/getmyinvoices/rules/route.ts"),
    read("app/page.tsx"),
  ]);

  assert.match(schema, /accountingCompanyAssignmentRules = sqliteTable\("accounting_company_assignment_rules"/);
  assert.match(schema, /matchedRuleId: integer\("matched_rule_id"\)/);
  assert.match(migration, /ALTER TABLE `getmyinvoices_document_inbox` ADD COLUMN `recipient_name`/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS `company_assignment_rules_supplier_status_idx`/);
  assert.doesNotMatch(migration, /\b(?:UPDATE|DELETE FROM)\s+`?getmyinvoices_document_inbox/i);

  assert.match(learning, /evidence\.length > 0 && evidence\.every/);
  assert.match(learning, /if \(!matches\.length\) return \{ status: "none"/);
  assert.match(learning, /if \(companies\.size > 1\) return \{ status: "conflict"/);
  assert.match(learning, /status = evidence\.length \? "active" : "needs_evidence"/);
  assert.match(learning, /supplierOnlyBlocked/);
  assert.match(learning, /conflictingCompaniesBlocked/);

  assert.match(documentsRoute, /user\.role !== "admin"/);
  assert.match(documentsRoute, /payload\.learnRule !== true/);
  assert.match(documentsRoute, /learnCompanyAssignmentRule/);
  assert.match(importRoute, /findLearnedCompanyAssignment/);
  assert.match(importRoute, /assignmentStatus: assignment\.status/);
  assert.match(importRoute, /existing 533 originals and their assignments/);
  assert.doesNotMatch(rulesRoute, /insert\(receiptUploads\)|insert\(cashbookQueue\)|receiptAccountMatches/);
  assert.match(rulesRoute, /learnedRuleSelfTest/);
  assert.match(rulesRoute, /payload\.action === "deactivate"/);
  assert.match(rulesRoute, /payload\.action === "delete"/);

  assert.match(page, /Gelernte Firmenregeln/);
  assert.match(page, /Firma bestätigen & Regel lernen/);
  assert.match(page, /Nur Firma bestätigen/);
  assert.match(page, /Rechnungsempfänger/);
  assert.match(page, /Schutzlogik sicher testen/);
  assert.match(page, /keine automatische Buchung, Zahlungsart oder Kontozuordnung/i);
});

test("protects receipt deletion, account matching and HTTPS pull cashbook tasks", async () => {
  const [page, receiptsRoute, cashbookRoute, accountRoute, handoffRoute, pairingsRoute, pairRoute, tasksRoute, botHelper, schema, migration, pullMigration, requestAuditMigration, css] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/receipts/route.ts"),
    read("app/api/cashbook/route.ts"),
    read("app/api/accounting/account-card/route.ts"),
    read("app/api/cashbook/handoff/route.ts"),
    read("app/api/cashbook/device/pairings/route.ts"),
    read("app/api/cashbook/device/pair/route.ts"),
    read("app/api/cashbook/device/tasks/route.ts"),
    read("db/cashbook-bot.ts"),
    read("db/schema.ts"),
    read("drizzle/0021_safe_receipt_cashbook_and_account_matching.sql"),
    read("drizzle/0022_cashbook_https_pull_devices.sql"),
    read("drizzle/0026_cashbook_handoff_request_audit.sql"),
    read("app/globals.css"),
  ]);

  assert.match(receiptsRoute, /export async function DELETE/);
  assert.match(receiptsRoute, /user\.role !== "admin"/);
  assert.match(receiptsRoute, /payload\.filename !== record\.filename/);
  assert.match(receiptsRoute, /confirmedAmount !== record\.grossAmountCents/);
  assert.match(receiptsRoute, /receiptAccountMatches/);
  assert.match(receiptsRoute, /accountingDocumentFingerprints/);
  assert.match(receiptsRoute, /cashbookHandoffItems/);
  assert.match(receiptsRoute, /queue\.status === "booked" \|\| queue\.status === "in_progress"/);
  assert.match(receiptsRoute, /await bucket\.delete\(record\.storageKey\)/);
  assert.match(receiptsRoute, /INSERT INTO receipt_deletion_audit/);
  assert.match(receiptsRoute, /Originaldatei wurde wiederhergestellt/);

  assert.match(accountRoute, /Konto & Karte ist nur für Administratoren sichtbar/);
  assert.match(accountRoute, /transaction\.matchState !== "unique_candidate"/);
  assert.match(accountRoute, /Mehrfachtreffer manuell prüfen/);
  assert.match(accountRoute, /booked: false/);
  assert.match(receiptsRoute, /targetTransactionId/);
  assert.match(receiptsRoute, /contentSha256/);
  assert.match(receiptsRoute, /Die offene Zeile bleibt bestehen/);
  assert.match(migration, /receipt_account_matches_transaction_active_unique/);
  assert.match(migration, /receipt_uploads_content_sha256_unique/);
  assert.doesNotMatch(migration, /\b(?:UPDATE|DELETE FROM)\s+`?(?:receipt_uploads|cashbook_queue|accounting_account_transactions|getmyinvoices_document_inbox)/i);

  assert.match(cashbookRoute, /Nur Administratoren dürfen Barbelege bearbeiten oder umstufen/);
  assert.match(cashbookRoute, /receiptDate} IS NULL/);
  assert.match(cashbookRoute, /desc\(cashbookQueue\.receiptDate\), desc\(cashbookQueue\.updatedAt\), desc\(cashbookQueue\.id\)/);
  assert.match(cashbookRoute, /summarizeCashQueue\(cashExpenses\)/);
  assert.match(cashbookRoute, /DELETE FROM cashbook_queue WHERE receipt_upload_id/);
  assert.match(cashbookRoute, /reclassified_to_account_card/);

  assert.match(handoffRoute, /user\.role !== "admin"/);
  assert.match(handoffRoute, /INTEGRATION_ENCRYPTION_KEY/);
  assert.match(handoffRoute, /payload\.action !== "prepare_handoff"/);
  assert.match(handoffRoute, /VALUES \(\?, \?, \?, \?, 'prepared'/);
  assert.match(handoffRoute, /receipt_fingerprint/);
  assert.match(handoffRoute, /rg-cashbook-v2-/);
  assert.match(handoffRoute, /status: "ready"/);
  assert.match(handoffRoute, /SELECT COUNT\(\*\) AS count FROM cashbook_bot_devices WHERE status = 'active'/);
  assert.match(handoffRoute, /availableDeviceCount/);
  assert.match(handoffRoute, /payload\.action === "trace_intent"/);
  assert.match(handoffRoute, /request_received/);
  assert.match(handoffRoute, /task_created/);
  assert.match(handoffRoute, /request_replayed/);
  assert.match(handoffRoute, /sameSelection && stillReady/);
  assert.match(handoffRoute, /X-RG-Handoff-Version/);
  assert.doesNotMatch(handoffRoute, /UPDATE cashbook_queue SET status = 'booked'/);

  assert.match(pairingsRoute, /payload\.action === "create_pairing"/);
  assert.match(pairingsRoute, /payload\.action === "revoke_device"/);
  assert.match(pairingsRoute, /user\.role !== "admin"/);
  assert.match(pairRoute, /normalizePairingCode/);
  assert.match(pairRoute, /UPDATE cashbook_bot_pairings SET status = 'claimed'/);
  assert.match(pairRoute, /device_token: deviceToken/);
  assert.match(pairRoute, /task_signing_key/);
  assert.match(botHelper, /hashToken\(token\)/);
  assert.match(botHelper, /reapExpiredCashbookTasks/);
  assert.match(botHelper, /lease_expired_review/);

  assert.match(tasksRoute, /payload\.action === "poll_ready"/);
  assert.match(tasksRoute, /payload\.action === "claim"/);
  assert.match(tasksRoute, /payload\.action === "result"/);
  for (const field of ["task_id", "batch_id", "receipt_id", "fingerprint", "date", "amount_cents", "supplier", "version", "idempotency_key"]) assert.match(tasksRoute, new RegExp(`${field}:`));
  assert.match(tasksRoute, /status: "in_progress"/);
  assert.match(tasksRoute, /status: "posted"/);
  assert.match(tasksRoute, /"needs_review"/);
  assert.match(tasksRoute, /Ein gebuchter Task ist unveränderlich/);
  assert.match(tasksRoute, /lease_expires_at > \?/);
  assert.match(tasksRoute, /UPDATE cashbook_queue SET status = 'booked'/);
  assert.match(tasksRoute, /externalReference\.length < 3/);
  assert.match(tasksRoute, /\["posted", "failed", "timeout"\]/);
  assert.match(tasksRoute, /export async function OPTIONS\(\)/);
  assert.doesNotMatch(tasksRoute, /Access-Control-Allow-Origin|127\.0\.0\.1|localhost/i);

  assert.match(schema, /cashbookHandoffBatches = sqliteTable\("cashbook_handoff_batches"/);
  assert.match(schema, /cashbookHandoffItems = sqliteTable\("cashbook_handoff_items"/);
  assert.match(schema, /cashbookBotPairings = sqliteTable\("cashbook_bot_pairings"/);
  assert.match(schema, /cashbookBotDevices = sqliteTable\("cashbook_bot_devices"/);
  assert.match(schema, /cashbookOpeningBalances = sqliteTable\("cashbook_opening_balances"/);
  assert.match(pullMigration, /CREATE TABLE IF NOT EXISTS `cashbook_bot_pairings`/);
  assert.match(pullMigration, /CREATE TABLE IF NOT EXISTS `cashbook_bot_devices`/);
  assert.match(pullMigration, /ADD COLUMN `lease_expires_at`/);
  assert.doesNotMatch(pullMigration, /\b(?:DELETE FROM|UPDATE)\s+`?(?:receipt_uploads|cashbook_queue|getmyinvoices_document_inbox)/i);
  assert.match(requestAuditMigration, /CREATE TABLE IF NOT EXISTS `cashbook_handoff_request_audit`/);
  assert.doesNotMatch(requestAuditMigration, /receipt_upload_id|amount_cents|vendor|filename/i);
  assert.match(page, /Beleg wirklich unwiderruflich löschen/);
  assert.match(page, /Bitte fehlende Belege hochladen/);
  assert.match(page, /Mehrfachtreffer · Admin-Prüfung/);
  assert.match(page, /Für enforePOS-Assistent bereitstellen/);
  assert.match(page, /createCashbookClientRequestId/);
  assert.match(page, /Für Assistent bereit/);
  assert.match(page, /Die Auswahl bleibt erhalten; bitte erneut versuchen/);
  assert.match(page, /Auftragsclient/);
  assert.match(page, /rg-handoff-2026-08-01-r4/);
  assert.match(page, /Jetzt sicher bereitstellen/);
  assert.match(page, /credentials: "same-origin"/);
  assert.match(page, /cache: "no-store"/);
  assert.doesNotMatch(page.slice(page.indexOf("const startHandoff"), page.indexOf("const cancelBatch")), /window\.confirm/);
  assert.match(page, /Einmaligen Gerätecode erstellen/);
  assert.match(page, /Der Assistent verbindet sich selbst über HTTPS/);
  assert.match(page, /erst nach atomarem Geräte-Claim/);
  assert.doesNotMatch(page, /127\.0\.0\.1|8765|X-RG-Pairing|lokale Pairing-ID|Einmalige Nonce/i);
  assert.match(page, /Gebuchte Barausgaben · Monatsarchiv/);
  assert.match(page, /Noch nicht vollständig angebunden/);
  assert.match(page, /Nur `booked` wird abgezogen/);
  assert.match(css, /\.cashbook-total/);
  assert.match(css, /\.cashbook-handoff-feedback\.success/);
  assert.match(css, /\.cashbook-handoff-confirmation/);
  assert.match(css, /@media\(max-width:520px\)\{\.cash-position-grid\{grid-template-columns:1fr\}/);
});

test("scopes Konto & Karte to Robertino's or City and protects neutral account documents", async () => {
  const [page, route, documentRoute, fileRoute, receiptRoute, sourceRoute, schema, migration, envTypes, css] = await Promise.all([
    read("app/page.tsx"),
    read("app/api/accounting/account-card/route.ts"),
    read("app/api/accounting/account-card/documents/route.ts"),
    read("app/api/accounting/account-card/file/route.ts"),
    read("app/api/receipts/route.ts"),
    read("app/api/receipt-sources/route.ts"),
    read("db/schema.ts"),
    read("drizzle/0029_account_card_company_scopes.sql"),
    read("cloudflare-env.d.ts"),
    read("app/globals.css"),
  ]);

  assert.match(page, /Firma auswählen/);
  assert.match(page, /Robertino’s/);
  assert.match(page, /City Apartments Trier GmbH/);
  assert.match(page, /SumUp verbinden/);
  assert.match(page, /Sparkassenkonto verbinden/);
  assert.match(page, /Kontoauszug hochladen/);
  assert.match(page, /Kreditkartenabrechnung hochladen/);
  assert.match(page, /Weiteres Dokument · Online\/Überweisung/);
  assert.match(page, /Kredit- und Debitkartenbelege/);
  assert.match(page, /Online- und Überweisungsbelege/);
  assert.match(page, /SumUp API-Key hinterlegen/);
  assert.match(page, /type="password"/);
  assert.match(page, /X-RG-CSRF/);
  assert.match(page, /keine Onlinebanking-Zugangsdaten, PIN\/TAN oder erfundene API-Key-Felder/i);
  assert.match(page, /api\/accounting\/account-card\?company=/);
  assert.match(page, /body: JSON\.stringify\(\{ action: "confirm_match", company/);
  assert.match(page, /AccountDocumentPreviewModal/);
  assert.match(css, /account-company-tabs/);

  assert.match(route, /type AccountCompany = "Restaurant" \| "Apartments"/);
  assert.match(route, /innerJoin\(accountingMonthlySources/);
  assert.match(route, /eq\(accountingMonthlySources\.company, company\)/);
  assert.match(route, /eq\(receiptUploads\.company, company\)/);
  assert.match(route, /cardPaymentMethods/);
  assert.match(route, /transferPaymentMethods/);
  assert.match(route, /receipt\.company !== company/);
  assert.match(route, /source_import_id IN \(SELECT id FROM accounting_monthly_sources WHERE company = \?\)/);
  assert.match(route, /accountingAccountConnections/);
  assert.doesNotMatch(route, /apiKey\s*:/i);

  assert.match(documentRoute, /user\.role !== "admin"/);
  assert.match(documentRoute, /companies\.has/);
  assert.match(documentRoute, /kinds\.has/);
  assert.match(documentRoute, /validateCanonicalReceiptPdf/);
  assert.match(documentRoute, /extractReceipt/);
  assert.match(documentRoute, /periodStart/);
  assert.match(documentRoute, /periodEnd/);
  assert.match(documentRoute, /account_card_document_id IS NULL/);
  assert.match(documentRoute, /receipt_upload_id IS NULL/);
  assert.match(documentRoute, /Die revisionssicheren Originalquellen fehlen oder sind unvollständig/);
  assert.match(fileRoute, /user\.role !== "admin"/);
  assert.match(fileRoute, /eq\(accountCardDocuments\.company, company\)/);
  assert.match(fileRoute, /private, no-store/);
  assert.match(fileRoute, /default-src 'none'; sandbox/);
  assert.match(receiptRoute, /innerJoin\(accountingMonthlySources/);
  assert.match(receiptRoute, /eq\(accountingMonthlySources\.company, selectedCompany\)/);
  assert.match(sourceRoute, /isNull\(receiptOriginalSources\.accountCardDocumentId\)/);

  assert.match(schema, /accountCardDocuments/);
  assert.match(schema, /accountCardDocumentId/);
  assert.match(migration, /CHECK \(`company` IN \('Restaurant', 'Apartments'\)\)/);
  assert.match(migration, /account_statement/);
  assert.match(migration, /credit_card_statement/);
  assert.match(migration, /online_transfer_document/);
  assert.doesNotMatch(migration, /UPDATE `receipt_uploads`|DELETE FROM `receipt_uploads`|UPDATE `accounting_account_transactions`|DELETE FROM `accounting_account_transactions`/);
  assert.doesNotMatch(envTypes, /SUMUP_API_KEY/);
  assert.match(envTypes, /INTEGRATION_ENCRYPTION_KEY\?: string/);
});

test("implements admin-only idempotent receipt bulk upload with safe ZIP review", async () => {
  const [page, bulkUi, zipSafety, bulkRoute, receiptsRoute, extraction, schema, migration, limitMigration, css] = await Promise.all([
    read("app/page.tsx"),
    read("app/bulk-receipt-upload.tsx"),
    read("app/receipt-bulk-zip.ts"),
    read("app/api/receipt-bulk/route.ts"),
    read("app/api/receipts/route.ts"),
    read("db/receipt-extraction.ts"),
    read("db/schema.ts"),
    read("drizzle/0025_admin_receipt_bulk_upload.sql"),
    read("drizzle/0027_receipt_bulk_limit_80.sql"),
    read("app/globals.css"),
  ]);
  assert.match(page, /adminView && stream === "general"/);
  assert.match(page, /BulkReceiptUpload/);
  assert.match(bulkUi, /Beleg oder Belege hochladen/);
  assert.match(bulkUi, /multiple/);
  assert.match(bulkUi, /onDrop/);
  assert.match(bulkUi, /Prüfliste bestätigen und hochladen/);
  assert.match(bulkUi, /Persistenzfreie Batch-Vorschau/);
  assert.match(bulkUi, /Sicher erneut versuchen/);
  assert.match(bulkUi, /unknown.*Datum|unbekanntes Datum/i);
  assert.match(bulkUi, /paymentMethod: ""/);
  assert.match(bulkUi, /<option value="">Bitte prüfen<\/option>/);
  assert.match(bulkUi, /cash: "Barzahlung"/);
  assert.match(bulkUi, /bank_transfer: "Banküberweisung"/);
  assert.match(bulkUi, /debit_card: "EC- \/ Debitkarte"/);
  assert.match(bulkUi, /credit_card: "Visa \/ Kreditkarte"/);
  assert.match(bulkUi, /&& candidate\.paymentMethod/);
  assert.match(bulkUi, /Für diesen Batch auswählen/);
  assert.match(bulkUi, /suggestDocumentGroups/);
  assert.match(bulkUi, /Automatisch als .*seitiges Dokument erkannt/);
  assert.match(bulkUi, /Seiten trennen/);
  assert.match(bulkUi, /Mit nächster Seite zusammenfassen/);
  assert.match(bulkUi, /extractionRequest\(canonical/);
  assert.match(extraction, /documentReference/);
  assert.match(extraction, /pageNumber/);
  assert.match(extraction, /über alle vorhandenen Seiten/);
  assert.match(zipSafety, /Unsicherer ZIP-Pfad/);
  assert.match(zipSafety, /Verschachteltes Archiv/);
  assert.match(zipSafety, /Ausführbare Datei/);
  assert.match(zipSafety, /BULK_MAX_COMPRESSION_RATIO/);
  assert.match(zipSafety, /BULK_MAX_FILES = 80/);
  assert.match(zipSafety, /BULK_MAX_ARCHIVE_ENTRIES = BULK_MAX_FILES \+ 20/);
  assert.match(zipSafety, /leere Placeholder-Datei/);
  assert.match(zipSafety, /Zentralverzeichnis ist ungültig oder liegt außerhalb/);
  assert.match(bulkRoute, /const maxItems = 80/);
  assert.match(bulkRoute, /user\.role !== "admin"/);
  assert.match(bulkRoute, /persisted: false/);
  assert.match(bulkRoute, /payload\.action === "preflight"/);
  assert.match(bulkRoute, /payload\.action !== "confirm"/);
  assert.match(bulkRoute, /possible_semantic/);
  assert.match(bulkRoute, /FROM json_each\(\?\)/);
  assert.match(bulkRoute, /One JSON-bound query/);
  assert.match(receiptsRoute, /readBulkUploadContext/);
  assert.match(receiptsRoute, /claimBulkItem/);
  assert.match(receiptsRoute, /alreadyStored/);
  assert.match(receiptsRoute, /bulkBatchId:/);
  assert.match(receiptsRoute, /bulkItemId:/);
  assert.match(schema, /receiptBulkUploadBatches/);
  assert.match(schema, /receiptBulkUploadItems/);
  assert.match(migration, /receipt_bulk_upload_items_idempotency_unique/);
  assert.match(migration, /receipt_uploads_bulk_item_unique/);
  assert.match(limitMigration, /total_items` BETWEEN 1 AND 80/);
  assert.match(limitMigration, /INSERT INTO `receipt_bulk_upload_batches_limit80`/);
  assert.doesNotMatch(limitMigration, /(?:DELETE FROM|UPDATE) `?(?:receipt_uploads|cashbook_queue|getmyinvoices_document_inbox)/i);
  assert.doesNotMatch(migration, /\b(?:DELETE FROM|UPDATE)\s+`?(?:receipt_uploads|cashbook_queue|getmyinvoices_document_inbox)/i);
  assert.match(css, /bulk-dropzone/);
});

test("handles Lodgify 429 once and persists the retry boundary", async () => {
  const [route, page] = await Promise.all([
    read("app/api/integrations/route.ts"),
    read("app/page.tsx"),
  ]);

  assert.match(route, /response\.headers\.get\("Retry-After"\)/);
  assert.match(route, /status === 429/);
  assert.match(route, /"rate_limited", retryNotBefore/);
  assert.match(route, /connection\.retryNotBefore[\s\S]*status: 429/);
  assert.match(route, /SET status = 'syncing'/);
  assert.match(route, /Ein Lodgify-Abgleich läuft bereits/);
  assert.equal((route.match(/fetch\(endpoint,/g) ?? []).length, 1);
  assert.doesNotMatch(route, /setTimeout\(/);
  assert.match(page, /lodgifySyncInFlightRef/);
  assert.match(page, /Erneut möglich in/);
});
