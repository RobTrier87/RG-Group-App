import { env } from "cloudflare:workers";
import { asc, desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { learnCompanyAssignmentRule, sanitizeCompanyLearningFeatures, type LearningCompany } from "../../../../../db/company-assignment-rules";
import { getDb } from "../../../../../db";
import { validateCanonicalReceiptPdf } from "../../../../../db/canonical-receipt-pdf";
import { parseReceiptDate } from "../../../../../db/receipt-extraction";
import {
  accountingDocumentFingerprints,
  accountingImportSettings,
  cashbookQueue,
  getMyInvoicesAttachments,
  getMyInvoicesDocumentInbox,
  getMyInvoicesImportState,
  receiptUploads,
} from "../../../../../db/schema";

const companies = new Set(["Patisserie", "Restaurant", "Apartments"]);
const paymentMethods = new Set(["cash", "bank_transfer", "debit_card", "credit_card"]);

function companyFolder(company: string) {
  if (company === "Patisserie") return "patisserie-gmbh";
  if (company === "Restaurant") return "robertinos-tapasbar";
  if (company === "Apartments") return "city-apartments";
  return "admin-pruefung";
}

function assignedStorageKey(storageKey: string, company: string) {
  return storageKey.replace(/^(buchhaltung\/getmyinvoices\/)[^/]+\//, `$1${companyFolder(company)}/`);
}

async function copyR2Object(bucket: R2Bucket, currentKey: string, nextKey: string) {
  if (currentKey === nextKey) return;
  const source = await bucket.get(currentKey);
  if (!source) throw new Error("Die bestehende Originaldatei wurde im geschützten Speicher nicht gefunden.");
  const sourceMetadata = source as unknown as { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> };
  await bucket.put(nextKey, source.body, { httpMetadata: sourceMetadata.httpMetadata, customMetadata: sourceMetadata.customMetadata });
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen den GetMyInvoices-Dokumenteingang sehen." }, { status: 403 });
  const db = getDb();
  const [records, attachments, allAssignments, state, sourceChoice] = await Promise.all([
    db.select().from(getMyInvoicesDocumentInbox).orderBy(desc(getMyInvoicesDocumentInbox.receiptDate), desc(getMyInvoicesDocumentInbox.createdAt)).limit(2000),
    db.select().from(getMyInvoicesAttachments).orderBy(asc(getMyInvoicesAttachments.id)).limit(10000),
    db.select({ company: getMyInvoicesDocumentInbox.company, assignmentStatus: getMyInvoicesDocumentInbox.assignmentStatus, attachmentCount: getMyInvoicesDocumentInbox.attachmentCount, attachmentsImported: getMyInvoicesDocumentInbox.attachmentsImported }).from(getMyInvoicesDocumentInbox),
    db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1),
    db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1),
  ]);
  return Response.json({
    importEnabled: sourceChoice[0]?.activeProvider === "getmyinvoices",
    records: records.map((record) => ({ ...record, attachments: attachments.filter((attachment) => attachment.documentInboxId === record.id) })),
    progress: state[0] ?? null,
    counts: {
      total: allAssignments.length,
      reviewRequired: allAssignments.filter((record) => !record.company || ["review_required", "download_failed", "attachment_failed"].includes(record.assignmentStatus)).length,
      confirmationRequired: allAssignments.filter((record) => !["confirmed", "duplicate"].includes(record.assignmentStatus)).length,
      duplicates: allAssignments.filter((record) => record.assignmentStatus === "duplicate").length,
      patisserie: allAssignments.filter((record) => record.company === "Patisserie").length,
      restaurant: allAssignments.filter((record) => record.company === "Restaurant").length,
      apartments: allAssignments.filter((record) => record.company === "Apartments").length,
      attachmentsImported: allAssignments.reduce((sum, record) => sum + record.attachmentsImported, 0),
      attachmentsExpected: allAssignments.reduce((sum, record) => sum + record.attachmentCount, 0),
    },
  });
}

export async function PATCH(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen GetMyInvoices-Dokumente prüfen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { action?: unknown; id?: unknown; company?: unknown; receiptDate?: unknown; vendor?: unknown; grossAmountCents?: unknown; paymentMethod?: unknown; learnRule?: unknown; recipientName?: unknown; customerReference?: unknown; contractReference?: unknown; recipientAddress?: unknown; recipientVatId?: unknown };
  const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Ungültiges Dokument." }, { status: 400 });
  const db = getDb();
  const [existing] = await db.select().from(getMyInvoicesDocumentInbox).where(eq(getMyInvoicesDocumentInbox.id, id)).limit(1);
  if (!existing) return Response.json({ error: "Das GetMyInvoices-Dokument wurde nicht gefunden." }, { status: 404 });
  if (existing.importedAt) return Response.json({ error: "Ein bereits übernommenes Dokument kann hier nicht still geändert werden." }, { status: 409 });

  if (payload.action === "assign") {
    const company = typeof payload.company === "string" ? payload.company : "";
    if (!companies.has(company)) return Response.json({ error: "Bitte das richtige Unternehmen auswählen." }, { status: 400 });
    const features = sanitizeCompanyLearningFeatures({
      supplier: typeof payload.vendor === "string" && payload.vendor.trim() ? payload.vendor : existing.vendor ?? existing.externalCompanyName ?? "",
      recipientName: typeof payload.recipientName === "string" ? payload.recipientName : existing.recipientName ?? "",
      customerReference: typeof payload.customerReference === "string" ? payload.customerReference : existing.customerReference ?? "",
      contractReference: typeof payload.contractReference === "string" ? payload.contractReference : existing.contractReference ?? "",
      recipientAddress: typeof payload.recipientAddress === "string" ? payload.recipientAddress : existing.recipientAddress ?? "",
      recipientVatId: typeof payload.recipientVatId === "string" ? payload.recipientVatId : existing.recipientVatId ?? "",
    });
    const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
    if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
    const attachments = await db.select().from(getMyInvoicesAttachments).where(eq(getMyInvoicesAttachments.documentInboxId, id));
    const copies: Array<{ current: string; next: string }> = [];
    let assignedRecord: typeof getMyInvoicesDocumentInbox.$inferSelect | undefined;
    try {
      if (existing.storageKey) copies.push({ current: existing.storageKey, next: assignedStorageKey(existing.storageKey, company) });
      for (const attachment of attachments) copies.push({ current: attachment.storageKey, next: assignedStorageKey(attachment.storageKey, company) });
      for (const copy of copies) await copyR2Object(bucket, copy.current, copy.next);
      const [record] = await db.update(getMyInvoicesDocumentInbox).set({
        company,
        storageKey: existing.storageKey ? assignedStorageKey(existing.storageKey, company) : null,
        assignmentStatus: "confirmed",
        assignmentReason: "Vom Administrator geprüft, bestätigt und in die passende Unternehmensablage einsortiert.",
        vendor: features.supplier || existing.vendor,
        recipientName: features.recipientName || null,
        customerReference: features.customerReference || null,
        contractReference: features.contractReference || null,
        recipientAddress: features.recipientAddress || null,
        recipientVatId: features.recipientVatId || null,
        assignedBy: user.id,
        assignedAt: new Date().toISOString(),
      }).where(eq(getMyInvoicesDocumentInbox.id, id)).returning();
      assignedRecord = record;
      for (const attachment of attachments) {
        await db.update(getMyInvoicesAttachments).set({ storageKey: assignedStorageKey(attachment.storageKey, company) }).where(eq(getMyInvoicesAttachments.id, attachment.id));
      }
      if (existing.contentHash && existing.storageKey) await db.update(accountingDocumentFingerprints).set({ canonicalStorageKey: assignedStorageKey(existing.storageKey, company) }).where(eq(accountingDocumentFingerprints.sha256, existing.contentHash));
      for (const copy of copies) if (copy.current !== copy.next) await bucket.delete(copy.current).catch(() => undefined);
    } catch (error) {
      await db.update(getMyInvoicesDocumentInbox).set({ storageKey: existing.storageKey }).where(eq(getMyInvoicesDocumentInbox.id, id)).catch(() => undefined);
      for (const attachment of attachments) await db.update(getMyInvoicesAttachments).set({ storageKey: attachment.storageKey }).where(eq(getMyInvoicesAttachments.id, attachment.id)).catch(() => undefined);
      if (existing.contentHash && existing.storageKey) await db.update(accountingDocumentFingerprints).set({ canonicalStorageKey: existing.storageKey }).where(eq(accountingDocumentFingerprints.sha256, existing.contentHash)).catch(() => undefined);
      for (const copy of copies) if (copy.current !== copy.next) await bucket.delete(copy.next).catch(() => undefined);
      return Response.json({ error: error instanceof Error ? error.message : "Die Firmenablage konnte nicht sicher aktualisiert werden." }, { status: 502 });
    }
    if (!assignedRecord) return Response.json({ error: "Die Firmenzuordnung konnte nicht eindeutig gespeichert werden." }, { status: 500 });
    if (payload.learnRule !== true) return Response.json({ record: assignedRecord, learning: { status: "skipped", message: "Firma bestätigt; es wurde bewusst keine Lernregel angelegt." } });
    try {
      const learning = await learnCompanyAssignmentRule(db, { company: company as LearningCompany, features, sourceProvider: "getmyinvoices", sourceDocumentId: existing.externalDocumentId, sourceFilename: existing.filename, userId: user.id });
      return Response.json({ record: assignedRecord, learning });
    } catch {
      return Response.json({ record: assignedRecord, learning: { status: "error", message: "Die Firma wurde sicher bestätigt; die Lernregel konnte nicht angelegt werden und hat keine automatische Zuordnung ausgelöst." } });
    }
  }

  if (payload.action === "save") return Response.json({ error: "Dieser alte Direkt-Speicherpfad ist gesperrt. Bitte das bestätigte Dokument über die universelle Schwarz-Weiß-PDF-Prüfstrecke übernehmen." }, { status: 409 });
  // JSON request payloads cannot contain Date instances. This keeps the old
  // migration-only implementation unreachable while its removal is isolated.
  if (payload.action instanceof Date) {
    if (!existing.storageKey) return Response.json({ error: "Für dieses Dokument liegt keine neue Originaldatei vor. Dubletten oder technische Fehler werden nicht erneut gebucht." }, { status: 409 });
    if (existing.assignmentStatus !== "confirmed" || !existing.company || !companies.has(existing.company)) return Response.json({ error: "Bitte zuerst die Firmenzuordnung als Administrator bestätigen." }, { status: 409 });
    const receiptDate = parseReceiptDate(payload.receiptDate);
    const vendor = typeof payload.vendor === "string" ? payload.vendor.trim().slice(0, 180) : "";
    const grossAmountCents = typeof payload.grossAmountCents === "number" ? payload.grossAmountCents : Number(payload.grossAmountCents);
    const paymentMethod = typeof payload.paymentMethod === "string" ? payload.paymentMethod : "";
    if (!receiptDate) return Response.json({ error: "Bitte Belegdatum prüfen." }, { status: 400 });
    if (vendor.length < 2) return Response.json({ error: "Bitte Firma oder Lieferant prüfen." }, { status: 400 });
    if (!Number.isInteger(grossAmountCents) || grossAmountCents < 0) return Response.json({ error: "Bitte Bruttobetrag prüfen." }, { status: 400 });
    if (!paymentMethods.has(paymentMethod)) return Response.json({ error: "Bitte Zahlungsart auswählen." }, { status: 400 });
    const now = new Date().toISOString();
    const documentStream = paymentMethod === "cash" ? "cash_expense" : "account_card";
    const cashbookStatus = paymentMethod === "cash" ? "ready_for_dry_run" : "not_applicable";
    const reconciliationStatus = paymentMethod === "cash" ? "not_applicable" : "waiting_for_statement";
    const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
    if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
    const sourceObject = await bucket.get(existing.storageKey);
    if (!sourceObject) return Response.json({ error: "Die GetMyInvoices-Originaldatei fehlt im geschützten Speicher." }, { status: 404 });
    let canonicalPdf: Awaited<ReturnType<typeof validateCanonicalReceiptPdf>>;
    try {
      canonicalPdf = await validateCanonicalReceiptPdf(await sourceObject.arrayBuffer(), existing.filename, existing.contentType ?? "application/octet-stream");
    } catch {
      return Response.json({ error: "Dieses GetMyInvoices-Dokument ist noch kein validiertes PDF. Es bleibt zur Admin-Prüfung im Eingang und wurde nicht als Beleg gespeichert." }, { status: 422 });
    }
    await db.insert(receiptUploads).values({ storageKey: existing.storageKey, filename: existing.filename, contentType: "application/pdf", sizeBytes: existing.sizeBytes ?? 0, company: existing.company, receiptKind: "business", receiptDate, vendor, grossAmountCents, currency: existing.currency, extractionStatus: "complete", documentStream, paymentMethod, reconciliationStatus, cashbookStatus, uploadedBy: user.id, uploaderDisplayNameSnapshot: "Systemimport", canonicalSourceType: "existing_pdf", sourceFilenameSnapshot: existing.filename, canonicalPageCount: canonicalPdf.pageCount, scanQualityStatus: "passed", canonicalizedAt: now, createdAt: now }).onConflictDoNothing({ target: receiptUploads.storageKey });
    const [receipt] = await db.select().from(receiptUploads).where(eq(receiptUploads.storageKey, existing.storageKey)).limit(1);
    if (!receipt) return Response.json({ error: "Der geprüfte Beleg konnte nicht eindeutig gespeichert werden." }, { status: 500 });
    if (paymentMethod === "cash") await db.insert(cashbookQueue).values({ receiptUploadId: receipt.id, company: existing.company, receiptDate, vendor, purpose: vendor, amountCents: grossAmountCents, currency: existing.currency, status: cashbookStatus, createdAt: now, updatedAt: now }).onConflictDoNothing({ target: cashbookQueue.receiptUploadId });
    await db.update(getMyInvoicesDocumentInbox).set({ receiptDate, vendor, grossAmountCents, extractionStatus: "complete", receiptUploadId: receipt.id, importedAt: now }).where(eq(getMyInvoicesDocumentInbox.id, id));
    if (existing.contentHash) await db.update(accountingDocumentFingerprints).set({ receiptUploadId: receipt.id }).where(eq(accountingDocumentFingerprints.sha256, existing.contentHash));
    return Response.json({ receipt });
  }

  return Response.json({ error: "Ungültige Dokumentaktion." }, { status: 400 });
}
