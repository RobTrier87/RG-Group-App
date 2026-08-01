import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { validateCanonicalReceiptPdf } from "../../../../../db/canonical-receipt-pdf";
import { getDb } from "../../../../../db";
import { parseReceiptDate } from "../../../../../db/receipt-extraction";
import { accountingDocumentFingerprints, cashbookQueue, dropboxDocumentInbox, receiptUploads } from "../../../../../db/schema";

const companies = new Set(["Patisserie", "Restaurant"]);
const paymentMethods = new Set(["cash", "bank_transfer", "debit_card", "credit_card"]);

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen den Dropbox-Dokumenteingang sehen." }, { status: 403 });
  const records = await getDb().select().from(dropboxDocumentInbox).orderBy(desc(dropboxDocumentInbox.modifiedAt), desc(dropboxDocumentInbox.createdAt)).limit(300);
  return Response.json({
    sourceFolder: "Roh im Pott",
    importEnabled: false,
    records,
    counts: {
      reviewRequired: records.filter((record) => record.assignmentStatus !== "confirmed").length,
      patisserie: records.filter((record) => record.assignmentStatus === "confirmed" && record.company === "Patisserie").length,
      restaurant: records.filter((record) => record.assignmentStatus === "confirmed" && record.company === "Restaurant").length,
    },
  });
}

export async function PATCH(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen die Firmenzuordnung bestätigen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { action?: unknown; id?: unknown; company?: unknown; receiptDate?: unknown; vendor?: unknown; grossAmountCents?: unknown; paymentMethod?: unknown };
  const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Ungültiges Dokument." }, { status: 400 });
  const db = getDb();
  const [existing] = await db.select().from(dropboxDocumentInbox).where(eq(dropboxDocumentInbox.id, id)).limit(1);
  if (!existing) return Response.json({ error: "Das Dropbox-Dokument wurde nicht gefunden." }, { status: 404 });
  if (existing.importedAt) return Response.json({ error: "Die Zuordnung eines bereits übernommenen Dokuments kann hier nicht still geändert werden." }, { status: 409 });

  if (payload.action === "assign") {
    const company = typeof payload.company === "string" ? payload.company : "";
    if (!companies.has(company)) return Response.json({ error: "Bitte das richtige Unternehmen auswählen." }, { status: 400 });
    const [record] = await db.update(dropboxDocumentInbox).set({
      company,
      assignmentStatus: "confirmed",
      assignmentReason: "Vom Administrator geprüft und bestätigt.",
      assignedBy: user.id,
      assignedAt: new Date().toISOString(),
    }).where(eq(dropboxDocumentInbox.id, id)).returning();
    return Response.json({ record });
  }

  if (payload.action === "save") return Response.json({ error: "Dieser alte Direkt-Speicherpfad ist gesperrt. Bitte das bestätigte Dokument über die universelle Schwarz-Weiß-PDF-Prüfstrecke übernehmen." }, { status: 409 });
  // JSON request payloads cannot contain Date instances. This keeps the old
  // migration-only implementation unreachable while its removal is isolated.
  if (payload.action instanceof Date) {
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
    if (!sourceObject) return Response.json({ error: "Die Dropbox-Originaldatei fehlt im geschützten Speicher." }, { status: 404 });
    let canonicalPdf: Awaited<ReturnType<typeof validateCanonicalReceiptPdf>>;
    try {
      canonicalPdf = await validateCanonicalReceiptPdf(await sourceObject.arrayBuffer(), existing.filename, existing.contentType ?? "application/octet-stream");
    } catch {
      return Response.json({ error: "Dieses Dropbox-Dokument ist noch kein validiertes PDF. Es bleibt zur Admin-Prüfung im Eingang und wurde nicht als Beleg gespeichert." }, { status: 422 });
    }
    await db.insert(receiptUploads).values({
      storageKey: existing.storageKey,
      filename: existing.filename,
      contentType: "application/pdf",
      sizeBytes: existing.sizeBytes ?? 0,
      company: existing.company,
      receiptKind: "business",
      receiptDate,
      vendor,
      grossAmountCents,
      currency: existing.currency,
      extractionStatus: "complete",
      documentStream,
      paymentMethod,
      reconciliationStatus,
      cashbookStatus,
      uploadedBy: user.id,
      uploaderDisplayNameSnapshot: "Systemimport",
      canonicalSourceType: "existing_pdf",
      sourceFilenameSnapshot: existing.filename,
      canonicalPageCount: canonicalPdf.pageCount,
      scanQualityStatus: "passed",
      canonicalizedAt: now,
      createdAt: now,
    }).onConflictDoNothing({ target: receiptUploads.storageKey });
    const [receipt] = await db.select().from(receiptUploads).where(eq(receiptUploads.storageKey, existing.storageKey)).limit(1);
    if (!receipt) return Response.json({ error: "Der geprüfte Beleg konnte nicht eindeutig gespeichert werden." }, { status: 500 });
    try {
      if (paymentMethod === "cash") await db.insert(cashbookQueue).values({
        receiptUploadId: receipt.id,
        company: existing.company,
        receiptDate,
        vendor,
        purpose: vendor,
        amountCents: grossAmountCents,
        currency: existing.currency,
        status: cashbookStatus,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoNothing({ target: cashbookQueue.receiptUploadId });
      await db.update(dropboxDocumentInbox).set({
        receiptDate,
        vendor,
        grossAmountCents,
        extractionStatus: "complete",
        receiptUploadId: receipt.id,
        importedAt: now,
      }).where(eq(dropboxDocumentInbox.id, id));
      if (existing.contentHash) await db.update(accountingDocumentFingerprints).set({ receiptUploadId: receipt.id }).where(eq(accountingDocumentFingerprints.sha256, existing.contentHash));
      return Response.json({ receipt });
    } catch (error) {
      throw error;
    }
  }

  return Response.json({ error: "Ungültige Dokumentaktion." }, { status: 400 });
}
