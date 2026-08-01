import { env } from "cloudflare:workers";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { extractReceipt, parseReceiptDate } from "../../../db/receipt-extraction";
import { dateDistanceDays, isRelevantAccountPayment } from "../../../db/accounting-safety";
import { validateCanonicalReceiptPdf } from "../../../db/canonical-receipt-pdf";
import { accountingAccountTransactions, accountingDocumentFingerprints, accountingMonthlySources, cashbookHandoffItems, cashbookQueue, dropboxDocumentInbox, getMyInvoicesDocumentInbox, receiptAccountMatches, receiptBulkUploadBatches, receiptBulkUploadItems, receiptOriginalSources, receiptUploads } from "../../../db/schema";

type ReceiptCompany = "Restaurant" | "Apartments" | "Patisserie" | "Buchhaltung";
type ReceiptStream = "general" | "cash_expense" | "account_card";
type ReceiptListStream = ReceiptStream | "all";
type PaymentMethod = "cash" | "bank_transfer" | "debit_card" | "credit_card";
type PaymentSelection = PaymentMethod | "unassigned";
type ReceiptKind = "business" | "private";
type UploadAction = "extract" | "extract_source" | "save";
type CanonicalSourceType = "existing_pdf" | "scanned_images";

const companies: ReceiptCompany[] = ["Restaurant", "Apartments", "Patisserie", "Buchhaltung"];
const receiptStreams: ReceiptStream[] = ["general", "cash_expense", "account_card"];
const paymentMethods: PaymentMethod[] = ["cash", "bank_transfer", "debit_card", "credit_card"];
const employeePaymentMethods = new Set<PaymentMethod>(["cash", "debit_card", "credit_card"]);
const maxFileSize = 25 * 1024 * 1024;
const maxOcrSourceSize = 8 * 1024 * 1024;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const hashPattern = /^[a-f0-9]{64}$/;

type BulkUploadContext = { batchId: string; itemId: string; idempotencyKey: string };

function readBulkUploadContext(request: Request): { context: BulkUploadContext | null; error?: string } {
  const batchId = request.headers.get("x-receipt-bulk-batch-id");
  const itemId = request.headers.get("x-receipt-bulk-item-id");
  const idempotencyKey = request.headers.get("x-receipt-idempotency-key");
  if (!batchId && !itemId && !idempotencyKey) return { context: null };
  if (!batchId || !itemId || !idempotencyKey || !uuidPattern.test(batchId) || !uuidPattern.test(itemId) || !hashPattern.test(idempotencyKey)) {
    return { context: null, error: "Ungültige oder unvollständige Massenupload-Idempotenzdaten." };
  }
  return { context: { batchId, itemId, idempotencyKey } };
}

async function updateBulkProgress(d1: D1Database, batchId: string, itemId: string, status: "uploading" | "stored" | "failed" | "duplicate", receiptUploadId: number | null, error: string | null) {
  const now = new Date().toISOString();
  await d1.batch([
    d1.prepare(`UPDATE receipt_bulk_upload_items
      SET status = ?, receipt_upload_id = COALESCE(?, receipt_upload_id), last_error = ?, updated_at = ?
      WHERE id = ? AND batch_id = ? AND status != 'stored'`)
      .bind(status, receiptUploadId, error?.slice(0, 500) ?? null, now, itemId, batchId),
    d1.prepare(`UPDATE receipt_bulk_upload_batches SET
      stored_items = (SELECT COUNT(*) FROM receipt_bulk_upload_items WHERE batch_id = ? AND status = 'stored'),
      failed_items = (SELECT COUNT(*) FROM receipt_bulk_upload_items WHERE batch_id = ? AND status IN ('failed', 'duplicate')),
      status = CASE
        WHEN (SELECT COUNT(*) FROM receipt_bulk_upload_items WHERE batch_id = ? AND status = 'stored') = total_items THEN 'complete'
        WHEN (SELECT COUNT(*) FROM receipt_bulk_upload_items WHERE batch_id = ? AND status IN ('failed', 'duplicate')) > 0 THEN 'partial'
        WHEN (SELECT COUNT(*) FROM receipt_bulk_upload_items WHERE batch_id = ? AND status = 'uploading') > 0 THEN 'uploading'
        ELSE 'ready'
      END,
      updated_at = ?
      WHERE id = ?`)
      .bind(batchId, batchId, batchId, batchId, batchId, now, batchId),
  ]);
}

async function claimBulkItem(d1: D1Database, batchId: string, itemId: string) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 10 * 60_000).toISOString();
  const result = await d1.prepare(`UPDATE receipt_bulk_upload_items
    SET status = 'uploading', last_error = NULL, updated_at = ?
    WHERE id = ? AND batch_id = ?
      AND (status IN ('ready', 'failed') OR (status = 'uploading' AND updated_at < ?))`)
    .bind(now.toISOString(), itemId, batchId, staleBefore).run();
  return Number(result.meta.changes ?? 0) === 1;
}

function safeFilename(name: string) {
  const cleaned = name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || "beleg";
}

function validOcrImage(bytes: Uint8Array, contentType: string) {
  if (contentType === "image/jpeg" || contentType === "image/jpg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png") return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (contentType === "image/webp") return bytes.length >= 12
    && new TextDecoder("latin1").decode(bytes.subarray(0, 4)) === "RIFF"
    && new TextDecoder("latin1").decode(bytes.subarray(8, 12)) === "WEBP";
  return false;
}

async function validateOcrSourcePdf(bytes: Uint8Array) {
  const latin1 = (value: Uint8Array) => new TextDecoder("latin1").decode(value);
  if (!latin1(bytes.subarray(0, Math.min(16, bytes.length))).startsWith("%PDF-")) throw new Error("Die OCR-PDF hat keinen gültigen PDF-Kopf.");
  if (!latin1(bytes.subarray(Math.max(0, bytes.length - 4096))).includes("%%EOF")) throw new Error("Die OCR-PDF ist unvollständig.");
  const documentText = latin1(bytes);
  if (/\/Encrypt\b|\/JavaScript\b|\/JS\b|\/Launch\b|\/EmbeddedFile\b|\/RichMedia\b/i.test(documentText)) throw new Error("Die OCR-PDF enthält aktive, verschlüsselte oder eingebettete Inhalte.");
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: true });
    const pageCount = pdf.getPageCount();
    if (!pageCount || pageCount > 25) throw new Error("PAGE_COUNT");
    const structure = pdf.context.enumerateIndirectObjects().map(([, object]) => object.toString().slice(0, 4096)).join("\n");
    if (/\/JavaScript\b|\/JS\b|\/Launch\b|\/EmbeddedFile\b|\/RichMedia\b|\/OpenAction\b|\/AA\b/i.test(structure)) throw new Error("ACTIVE_CONTENT");
  } catch {
    throw new Error("Die OCR-PDF ist beschädigt, verschlüsselt oder strukturell ungültig.");
  }
}

function companyFolder(company: ReceiptCompany) {
  return { Restaurant: "robertinos", Apartments: "city-apartments", Patisserie: "patisserie-gmbh", Buchhaltung: "allgemein" }[company];
}

function streamFolder(stream: ReceiptStream) {
  if (stream === "cash_expense") return "kasse-barausgaben";
  if (stream === "account_card") return "konto-und-karte";
  return "belege";
}

function parseStream(value: FormDataEntryValue | string | null): ReceiptStream | null {
  return receiptStreams.includes(value as ReceiptStream) ? value as ReceiptStream : null;
}

function parseListStream(value: string | null): ReceiptListStream | null {
  return value === "all" ? "all" : parseStream(value);
}

function parsePaymentMethod(value: FormDataEntryValue | string | null): PaymentMethod | null {
  return paymentMethods.includes(value as PaymentMethod) ? value as PaymentMethod : null;
}

function parsePaymentSelection(value: unknown): PaymentSelection | null {
  if (value === "unassigned") return "unassigned";
  return typeof value === "string" ? parsePaymentMethod(value) : null;
}

function normalizeStoredPayment(value: string): PaymentSelection {
  if (value === "bank_account") return "bank_transfer";
  if (value === "ec_card") return "debit_card";
  if (value === "visa" || value === "other_card") return "credit_card";
  return parsePaymentSelection(value) ?? "unassigned";
}

function parseReceiptKind(value: FormDataEntryValue | string | null): ReceiptKind | null {
  return value === "business" || value === "private" ? value : null;
}

function receiptStreamCondition(stream: ReceiptListStream) {
  if (stream === "all") return undefined;
  if (stream === "cash_expense") return and(eq(receiptUploads.receiptKind, "business"), eq(receiptUploads.documentStream, "cash_expense"), eq(receiptUploads.paymentMethod, "cash"));
  if (stream === "account_card") return and(eq(receiptUploads.receiptKind, "business"), eq(receiptUploads.documentStream, "account_card"), inArray(receiptUploads.paymentMethod, ["bank_transfer", "debit_card", "credit_card", "bank_account", "ec_card", "visa", "other_card"]));
  return and(eq(receiptUploads.documentStream, "general"), eq(receiptUploads.paymentMethod, "unassigned"));
}

type UploadRequest = {
  file: File | null;
  company: string | null;
  stream: ReceiptStream | null;
  paymentMethod: PaymentMethod | null;
  receiptKind: ReceiptKind | null;
  action: UploadAction | null;
  receiptDate: string | null;
  vendor: string | null;
  grossAmountCents: string | null;
  targetTransactionId: string | null;
  canonicalSourceType: CanonicalSourceType | null;
  sourceFilenames: string | null;
  canonicalPageCount: string | null;
  scanQualityStatus: string | null;
  originalSourceIds: string[];
  importProvider: "dropbox" | "getmyinvoices" | null;
  importDocumentId: number | null;
  error?: string;
};

function parseCanonicalSourceType(value: string | null): CanonicalSourceType | null {
  return value === "existing_pdf" || value === "scanned_images" ? value : null;
}

function canonicalSourceNames(value: string | null) {
  if (!value) return [];
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch { /* validate encoded value below */ }
  return decoded.split("\n").map((name) => name.trim().slice(0, 220)).filter(Boolean).slice(0, 25);
}

function originalSourceIds(value: string | null) {
  if (!value) return [];
  const ids = value.split(",").map((id) => id.trim()).filter(Boolean).slice(0, 25);
  return ids.length === new Set(ids).size && ids.every((id) => uuidPattern.test(id)) ? ids : [];
}

function importProvider(value: string | null) {
  return value === "dropbox" || value === "getmyinvoices" ? value : null;
}

// iPhone photos are sent as a raw file body instead of multipart form data.
// This avoids a small multipart-parser limit in the app runtime while keeping
// the same validation and protected R2 storage on the server.
async function readUploadRequest(request: Request): Promise<UploadRequest> {
  const encodedFilename = request.headers.get("x-receipt-filename");
  if (encodedFilename) {
    let filename = "beleg";
    try { filename = decodeURIComponent(encodedFilename) || filename; } catch { /* use fallback */ }
    const url = new URL(request.url);
    const company = url.searchParams.get("company");
    const stream = parseStream(url.searchParams.get("stream") ?? "general");
    const paymentMethod = parsePaymentMethod(url.searchParams.get("paymentMethod"));
    const receiptKind = parseReceiptKind(url.searchParams.get("receiptKind"));
    const action = ["extract", "extract_source", "save"].includes(url.searchParams.get("action") ?? "") ? url.searchParams.get("action") as UploadAction : null;
    const receiptDate = url.searchParams.get("receiptDate");
    const vendor = url.searchParams.get("vendor");
    const grossAmountCents = url.searchParams.get("grossAmountCents");
    const targetTransactionId = url.searchParams.get("targetTransactionId");
    const canonicalSourceType = parseCanonicalSourceType(request.headers.get("x-receipt-source-type"));
    const sourceFilenames = request.headers.get("x-receipt-source-filenames");
    const canonicalPageCount = request.headers.get("x-receipt-page-count");
    const scanQualityStatus = request.headers.get("x-receipt-quality-status");
    const sourceIds = originalSourceIds(request.headers.get("x-receipt-original-source-ids"));
    const provider = importProvider(url.searchParams.get("importProvider"));
    const documentId = Number(url.searchParams.get("importDocumentId"));
    const importDocumentId = Number.isInteger(documentId) && documentId > 0 ? documentId : null;
    const bytes = await request.arrayBuffer().catch(() => null);
    if (!bytes?.byteLength) return { file: null, company, stream, paymentMethod, receiptKind, action, receiptDate, vendor, grossAmountCents, targetTransactionId, canonicalSourceType, sourceFilenames, canonicalPageCount, scanQualityStatus, originalSourceIds: sourceIds, importProvider: provider, importDocumentId, error: "Die ausgewählte Datei konnte nicht gelesen werden. Bitte wähle sie erneut aus." };
    if (bytes.byteLength > maxFileSize) return { file: null, company, stream, paymentMethod, receiptKind, action, receiptDate, vendor, grossAmountCents, targetTransactionId, canonicalSourceType, sourceFilenames, canonicalPageCount, scanQualityStatus, originalSourceIds: sourceIds, importProvider: provider, importDocumentId, error: "Datei ist größer als 25 MB." };
    const contentType = request.headers.get("content-type")?.split(";", 1)[0] || "application/octet-stream";
    return { file: new File([bytes], filename, { type: contentType }), company, stream, paymentMethod, receiptKind, action, receiptDate, vendor, grossAmountCents, targetTransactionId, canonicalSourceType, sourceFilenames, canonicalPageCount, scanQualityStatus, originalSourceIds: sourceIds, importProvider: provider, importDocumentId };
  }

  const form = await request.formData().catch(() => null);
  if (!form) return { file: null, company: null, stream: null, paymentMethod: null, receiptKind: null, action: null, receiptDate: null, vendor: null, grossAmountCents: null, targetTransactionId: null, canonicalSourceType: null, sourceFilenames: null, canonicalPageCount: null, scanQualityStatus: null, originalSourceIds: [], importProvider: null, importDocumentId: null, error: "Die ausgewählte Datei konnte nicht gelesen werden. Bitte wähle das PDF erneut aus." };
  const actionValue = form.get("action");
  return {
    file: form.get("file") instanceof File ? form.get("file") as File : null,
    company: form.get("company") as string | null,
    stream: parseStream(form.get("stream") ?? "general"),
    paymentMethod: parsePaymentMethod(form.get("paymentMethod")),
    receiptKind: parseReceiptKind(form.get("receiptKind")),
    action: typeof actionValue === "string" && ["extract", "extract_source", "save"].includes(actionValue) ? actionValue as UploadAction : null,
    receiptDate: typeof form.get("receiptDate") === "string" ? String(form.get("receiptDate")) : null,
    vendor: typeof form.get("vendor") === "string" ? String(form.get("vendor")) : null,
    grossAmountCents: typeof form.get("grossAmountCents") === "string" ? String(form.get("grossAmountCents")) : null,
    targetTransactionId: typeof form.get("targetTransactionId") === "string" ? String(form.get("targetTransactionId")) : null,
    canonicalSourceType: parseCanonicalSourceType(typeof form.get("canonicalSourceType") === "string" ? String(form.get("canonicalSourceType")) : null),
    sourceFilenames: typeof form.get("sourceFilenames") === "string" ? String(form.get("sourceFilenames")) : null,
    canonicalPageCount: typeof form.get("canonicalPageCount") === "string" ? String(form.get("canonicalPageCount")) : null,
    scanQualityStatus: typeof form.get("scanQualityStatus") === "string" ? String(form.get("scanQualityStatus")) : null,
    originalSourceIds: originalSourceIds(typeof form.get("originalSourceIds") === "string" ? String(form.get("originalSourceIds")) : null),
    importProvider: null,
    importDocumentId: null,
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Beleglisten sind ausschließlich für Administratoren sichtbar." }, { status: 403 });
  const stream = parseListStream(new URL(request.url).searchParams.get("stream") ?? "general");
  if (!stream) return Response.json({ error: "Ungültiger Buchhaltungsbereich." }, { status: 400 });
  const db = getDb();
  const records = await db.select({
    id: receiptUploads.id,
    filename: receiptUploads.filename,
    company: receiptUploads.company,
    receiptDate: receiptUploads.receiptDate,
    vendor: receiptUploads.vendor,
    grossAmountCents: receiptUploads.grossAmountCents,
    currency: receiptUploads.currency,
    extractionStatus: receiptUploads.extractionStatus,
    documentStream: receiptUploads.documentStream,
    paymentMethod: receiptUploads.paymentMethod,
    receiptKind: receiptUploads.receiptKind,
    reconciliationStatus: receiptUploads.reconciliationStatus,
    cashbookStatus: receiptUploads.cashbookStatus,
    createdAt: receiptUploads.createdAt,
    uploadedBy: sql<string>`CASE
      WHEN NULLIF(TRIM(${receiptUploads.uploaderDisplayNameSnapshot}), '') IS NOT NULL THEN ${receiptUploads.uploaderDisplayNameSnapshot}
      WHEN EXISTS (SELECT 1 FROM dropbox_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id})
        OR EXISTS (SELECT 1 FROM getmyinvoices_document_inbox source WHERE source.receipt_upload_id = ${receiptUploads.id}) THEN 'Systemimport'
      ELSE 'Unbekannt'
    END`,
  }).from(receiptUploads)
    .where(receiptStreamCondition(stream))
    .orderBy(desc(receiptUploads.receiptDate), desc(receiptUploads.createdAt)).limit(300);
  return Response.json({ records, canView: true });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const bulkUpload = readBulkUploadContext(request);
  if (bulkUpload.error) return Response.json({ error: bulkUpload.error }, { status: 400 });
  if (bulkUpload.context && user.role !== "admin") return Response.json({ error: "Der Massenupload ist ausschließlich für Administratoren verfügbar." }, { status: 403 });
  const upload = await readUploadRequest(request);
  if (upload.error) return Response.json({ error: upload.error }, { status: 400 });
  const {
    file,
    company,
    stream: requestedStream,
    paymentMethod: requestedPaymentMethod,
    receiptKind: requestedReceiptKind,
    action,
    receiptDate: requestedReceiptDate,
    vendor: requestedVendor,
    grossAmountCents: requestedGrossAmountCents,
    targetTransactionId: requestedTargetTransactionId,
    canonicalSourceType,
    sourceFilenames,
    canonicalPageCount: requestedCanonicalPageCount,
    scanQualityStatus,
    originalSourceIds: requestedOriginalSourceIds,
    importProvider: requestedImportProvider,
    importDocumentId: requestedImportDocumentId,
  } = upload;
  if (!file) return Response.json({ error: "Bitte wähle einen Beleg aus." }, { status: 400 });
  const selectedCompany = user.role === "admin" ? company as ReceiptCompany : user.businessUnit as ReceiptCompany | null;
  if (!selectedCompany || !companies.includes(selectedCompany) || (user.role !== "admin" && !["Restaurant", "Apartments"].includes(selectedCompany))) {
    return Response.json({ error: user.role === "admin" ? "Bitte wähle den passenden Buchhaltungsordner." : "Dein Mitarbeiterkonto ist keinem Unternehmensbereich zugeordnet." }, { status: user.role === "admin" ? 400 : 403 });
  }
  if (!requestedStream || !action) return Response.json({ error: "Ungültiger Beleg-Upload." }, { status: 400 });
  if (bulkUpload.context && action !== "save") return Response.json({ error: "Batch-Idempotenzdaten sind nur beim bestätigten Speichern zulässig." }, { status: 400 });
  const targetTransactionId = requestedTargetTransactionId ? Number(requestedTargetTransactionId) : null;
  if (targetTransactionId !== null && (!Number.isInteger(targetTransactionId) || targetTransactionId < 1)) return Response.json({ error: "Ungültige SumUp-Transaktion." }, { status: 400 });
  if (targetTransactionId !== null && user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen einen Upload an eine Kontotransaktion binden." }, { status: 403 });
  const paymentMethod: PaymentMethod | null = requestedPaymentMethod;
  if (!paymentMethod) return Response.json({ error: "Bitte wähle zuerst eine gültige Zahlungsart." }, { status: 400 });
  if (user.role !== "admin" && !employeePaymentMethods.has(paymentMethod)) return Response.json({ error: "Mitarbeitende dürfen ausschließlich Barzahlung, EC-/Debitkarte oder Kreditkarte wählen." }, { status: 403 });
  const receiptKind: ReceiptKind = user.role === "admin" ? requestedReceiptKind ?? "business" : "business";
  if (user.role === "admin" && requestedStream === "account_card" && paymentMethod === "cash") return Response.json({ error: "Im Bereich Konto & Karte sind nur Bank-, Debit- und Kreditkartenzahlungen erlaubt." }, { status: 400 });
  if (!file.size || file.size > maxFileSize) return Response.json({ error: "Datei ist leer oder größer als 25 MB." }, { status: 400 });
  if (action === "extract_source") {
    if (file.size > maxOcrSourceSize) return Response.json({ error: "Die OCR-Arbeitsdatei ist größer als 8 MB. Bitte kleinere Originalaufnahme verwenden." }, { status: 413 });
    const contentType = file.type.split(";", 1)[0].trim().toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (contentType === "application/pdf") {
      try {
        await validateOcrSourcePdf(bytes);
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : "Das OCR-Quell-PDF ist ungültig." }, { status: 400 });
      }
    } else if (!validOcrImage(bytes, contentType)) {
      return Response.json({ error: "Für die OCR-Quelle sind ausschließlich unveränderte JPEG-, PNG-, WebP- oder sichere PDF-Dateien erlaubt." }, { status: 400 });
    }
    const extraction = await extractReceipt(new File([bytes], file.name, { type: contentType }), env.OPENAI_API_KEY);
    return Response.json({ extraction, persisted: false }, { headers: { "Cache-Control": "no-store" } });
  }
  if (!canonicalSourceType) return Response.json({ error: "Die lokale PDF-Umwandlung fehlt. Bitte den Beleg erneut über den Scanner auswählen." }, { status: 400 });
  if (scanQualityStatus !== "passed") return Response.json({ error: "Der Scan hat die Lesbarkeitsprüfung nicht bestanden und wurde nicht gespeichert. Bitte Vorschau prüfen und neu scannen." }, { status: 422 });
  const fileBytes = await file.arrayBuffer();
  let canonicalPdf: Awaited<ReturnType<typeof validateCanonicalReceiptPdf>>;
  try {
    canonicalPdf = await validateCanonicalReceiptPdf(fileBytes, file.name, file.type);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Das kanonische PDF ist ungültig." }, { status: 400 });
  }
  const declaredPageCount = Number(requestedCanonicalPageCount);
  if (!Number.isInteger(declaredPageCount) || declaredPageCount !== canonicalPdf.pageCount) return Response.json({ error: "Die geprüfte Seitenzahl stimmt nicht mit dem PDF überein." }, { status: 400 });
  const sourceNames = canonicalSourceNames(sourceFilenames);
  const sourceExtensions = sourceNames.map((name) => name.split(".").pop()?.toLowerCase() ?? "");
  if (canonicalSourceType === "existing_pdf" && (sourceNames.length !== 1 || sourceExtensions[0] !== "pdf")) {
    return Response.json({ error: "Eine normalisierte PDF-Quelle benötigt genau einen nachvollziehbaren Originaldateinamen." }, { status: 400 });
  }
  if (canonicalSourceType === "scanned_images" && (sourceNames.length !== canonicalPdf.pageCount || sourceExtensions.some((item) => !["jpg", "jpeg", "png", "heic", "heif", "webp"].includes(item)))) {
    return Response.json({ error: "Bildquellen und PDF-Seiten sind nicht eindeutig nachvollziehbar. Bitte Scan erneut erstellen." }, { status: 400 });
  }

  if (action === "extract") {
    const extraction = await extractReceipt(new File([Uint8Array.from(canonicalPdf.bytes).buffer], file.name, { type: "application/pdf" }), env.OPENAI_API_KEY);
    return Response.json({ extraction });
  }
  if (!canonicalPdf.ocrTextPresent) return Response.json({ error: "Die zuverlässige OCR-Textschicht fehlt. Das Dokument wurde nicht gespeichert und muss erneut ausgelesen werden." }, { status: 422 });
  const hasImportContext = requestedImportProvider !== null || requestedImportDocumentId !== null;
  if (hasImportContext && (!requestedImportProvider || !requestedImportDocumentId || user.role !== "admin")) return Response.json({ error: "Der geschützte Systemimport-Kontext ist ungültig." }, { status: 403 });
  if (!hasImportContext && requestedOriginalSourceIds.length !== sourceNames.length) return Response.json({ error: "Die revisionssicheren Originalquellen fehlen oder sind unvollständig. Bitte den Beleg erneut bestätigen." }, { status: 409 });

  const confirmedReceiptDate = parseReceiptDate(requestedReceiptDate);
  const confirmedVendor = requestedVendor?.trim().slice(0, 180) ?? "";
  const confirmedGrossAmountCents = requestedGrossAmountCents === null ? null : Number(requestedGrossAmountCents);
  if (!confirmedReceiptDate) return Response.json({ error: "Bitte prüfe und bestätige das Belegdatum." }, { status: 400 });
  if (confirmedVendor.length < 2) return Response.json({ error: "Bitte prüfe und bestätige Firma oder Lieferant." }, { status: 400 });
  if (confirmedGrossAmountCents === null || !Number.isInteger(confirmedGrossAmountCents) || confirmedGrossAmountCents < 0) {
    return Response.json({ error: "Bitte prüfe und bestätige den Bruttobetrag." }, { status: 400 });
  }
  const stream: ReceiptStream = receiptKind === "private" ? "general" : paymentMethod === "cash" ? "cash_expense" : "account_card";
  if (targetTransactionId !== null && receiptKind !== "business") return Response.json({ error: "Private Belege dürfen keiner betrieblichen Kontotransaktion zugeordnet werden." }, { status: 400 });
  if (targetTransactionId !== null && stream !== "account_card") return Response.json({ error: "Eine Kontotransaktion kann nur mit einem Bank- oder Kartenbeleg verknüpft werden." }, { status: 400 });
  const db = getDb();
  let importSource: {
    provider: "dropbox" | "getmyinvoices";
    id: number;
    storageKey: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    contentHash: string | null;
    receiptUploadId: number | null;
  } | null = null;
  if (requestedImportProvider && requestedImportDocumentId) {
    const [source] = requestedImportProvider === "dropbox"
      ? await db.select().from(dropboxDocumentInbox).where(eq(dropboxDocumentInbox.id, requestedImportDocumentId)).limit(1)
      : await db.select().from(getMyInvoicesDocumentInbox).where(eq(getMyInvoicesDocumentInbox.id, requestedImportDocumentId)).limit(1);
    if (!source || !source.storageKey || source.company !== selectedCompany || source.assignmentStatus !== "confirmed") return Response.json({ error: "Die bestätigte Systemimport-Quelle passt nicht eindeutig zu diesem Unternehmen." }, { status: 409 });
    if (source.receiptUploadId) {
      const [existingRecord] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, source.receiptUploadId)).limit(1);
      if (existingRecord) return Response.json({ record: existingRecord, idempotent: true }, { status: 200 });
    }
    if (sourceNames.length !== 1 || sourceNames[0] !== source.filename) return Response.json({ error: "Originaldateiname und Systemimport-Quelle stimmen nicht überein." }, { status: 409 });
    importSource = {
      provider: requestedImportProvider,
      id: source.id,
      storageKey: source.storageKey,
      filename: source.filename,
      contentType: source.contentType ?? "application/octet-stream",
      sizeBytes: source.sizeBytes ?? 0,
      contentHash: source.contentHash ?? null,
      receiptUploadId: source.receiptUploadId,
    };
  }
  const contentSha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", fileBytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  let bulkItem: typeof receiptBulkUploadItems.$inferSelect | null = null;
  if (bulkUpload.context) {
    if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
    const [[batch], [item], [alreadyStored]] = await Promise.all([
      db.select().from(receiptBulkUploadBatches).where(eq(receiptBulkUploadBatches.id, bulkUpload.context.batchId)).limit(1),
      db.select().from(receiptBulkUploadItems).where(and(eq(receiptBulkUploadItems.id, bulkUpload.context.itemId), eq(receiptBulkUploadItems.batchId, bulkUpload.context.batchId))).limit(1),
      db.select().from(receiptUploads).where(eq(receiptUploads.bulkItemId, bulkUpload.context.itemId)).limit(1),
    ]);
    if (!batch || batch.createdBy !== user.id || !item || item.idempotencyKey !== bulkUpload.context.idempotencyKey) {
      return Response.json({ error: "Der bestätigte Batch oder seine Idempotenz-ID ist ungültig." }, { status: 403 });
    }
    if (alreadyStored) {
      await updateBulkProgress(d1, batch.id, item.id, "stored", alreadyStored.id, null).catch(() => undefined);
      return Response.json({ record: alreadyStored, idempotent: true }, { status: 200 });
    }
    if (item.status === "stored") return Response.json({ error: "Der Batch meldet den Beleg als gespeichert, aber der Belegdatensatz fehlt. Bitte nicht erneut hochladen und den Fall prüfen lassen." }, { status: 409 });
    const metadataMatches = item.canonicalFilename === file.name
      && item.contentSha256 === contentSha256
      && item.company === selectedCompany
      && item.receiptKind === receiptKind
      && item.paymentMethod === paymentMethod
      && item.receiptDate === confirmedReceiptDate
      && item.vendor === confirmedVendor
      && item.grossAmountCents === confirmedGrossAmountCents
      && item.canonicalSourceType === canonicalSourceType
      && item.sourceFilenames === JSON.stringify(sourceNames)
      && item.canonicalPageCount === canonicalPdf.pageCount
      && item.scanQualityStatus === scanQualityStatus;
    if (!metadataMatches) {
      await updateBulkProgress(d1, batch.id, item.id, "failed", null, "Datei oder Prüfdaten stimmen nicht mit der bestätigten Position überein.").catch(() => undefined);
      return Response.json({ error: "Der Beleg stimmt nicht mehr mit der ausdrücklich bestätigten Batch-Prüfliste überein." }, { status: 409 });
    }
    if (!await claimBulkItem(d1, batch.id, item.id)) return Response.json({ error: "Dieser Batch-Beleg wird bereits verarbeitet oder ist gesperrt. Es wurde kein zweiter Upload gestartet." }, { status: 409 });
    bulkItem = item;
  }
  const sourceRows = importSource ? [] : await db.select().from(receiptOriginalSources).where(inArray(receiptOriginalSources.id, requestedOriginalSourceIds));
  sourceRows.sort((left, right) => left.position - right.position);
  const validSources = importSource !== null || (sourceRows.length === sourceNames.length && sourceRows.every((source, index) => (
    source.uploadedBy === user.id
    && source.accountCardDocumentId === null
    && source.sourceFilename === sourceNames[index]
    && source.position === index
    && source.contentSha256.length === 64
  )));
  if (!validSources) return Response.json({ error: "Die Originalquellen konnten nicht eindeutig der Arbeitsfassung zugeordnet werden." }, { status: 409 });
  const attachedReceiptIds = [...new Set(sourceRows.map((source) => source.receiptUploadId).filter((id): id is number => id !== null))];
  if (attachedReceiptIds.length === 1 && sourceRows.every((source) => source.status === "attached" && source.receiptUploadId === attachedReceiptIds[0])) {
    const [existingRecord] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, attachedReceiptIds[0])).limit(1);
    if (existingRecord) return Response.json(user.role === "admin" ? { record: existingRecord, idempotent: true } : { ok: true, idempotent: true }, { status: 200 });
  }
  if (!importSource && !sourceRows.every((source) => source.status === "staged" && source.receiptUploadId === null && source.accountCardDocumentId === null && source.expiresAt !== null && source.expiresAt >= new Date().toISOString())) {
    return Response.json({ error: "Die Originalquellen sind abgelaufen oder bereits einem anderen Beleg zugeordnet." }, { status: 409 });
  }
  if (targetTransactionId !== null) {
    const [transaction] = await db.select({
      id: accountingAccountTransactions.id,
      bookingDate: accountingAccountTransactions.bookingDate,
      amountCents: accountingAccountTransactions.amountCents,
      currency: accountingAccountTransactions.currency,
      direction: accountingAccountTransactions.direction,
    }).from(accountingAccountTransactions)
      .innerJoin(accountingMonthlySources, eq(accountingAccountTransactions.sourceImportId, accountingMonthlySources.id))
      .where(and(eq(accountingAccountTransactions.id, targetTransactionId), eq(accountingMonthlySources.company, selectedCompany))).limit(1);
    const [existingMatch] = await db.select().from(receiptAccountMatches).where(and(eq(receiptAccountMatches.accountTransactionId, targetTransactionId), inArray(receiptAccountMatches.status, ["proposed", "confirmed"]))).limit(1);
    if (!transaction || !isRelevantAccountPayment(transaction)) return Response.json({ error: "Die gewählte SumUp-Zeile ist keine offene kontorelevante Zahlung." }, { status: 409 });
    if (existingMatch) return Response.json({ error: "Diese SumUp-Transaktion ist bereits einem Beleg zugeordnet." }, { status: 409 });
    if (Math.abs(transaction.amountCents) !== confirmedGrossAmountCents || transaction.currency !== "EUR" || dateDistanceDays(transaction.bookingDate, confirmedReceiptDate) > 14) {
      return Response.json({ error: "Belegbetrag, Währung oder Datum passen nicht eindeutig zur ausgewählten SumUp-Transaktion. Die offene Zeile bleibt bestehen." }, { status: 409 });
    }
  }
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher wird noch aktiviert. Bitte gleich noch einmal versuchen." }, { status: 503 });
  let importOriginalHash: string | null = null;
  if (importSource) {
    const originalObject = await bucket.get(importSource.storageKey);
    if (!originalObject) return Response.json({ error: "Die revisionssichere Systemimport-Originalquelle fehlt im geschützten Speicher." }, { status: 404 });
    const originalBytes = await originalObject.arrayBuffer();
    importOriginalHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", originalBytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (importSource.contentHash && importSource.contentHash !== importOriginalHash) return Response.json({ error: "Die Systemimport-Originalquelle stimmt nicht mehr mit ihrer gespeicherten Prüfsumme überein." }, { status: 409 });
    if (importSource.sizeBytes && importSource.sizeBytes !== originalBytes.byteLength) return Response.json({ error: "Die Größe der Systemimport-Originalquelle stimmt nicht mit dem Prüfdatensatz überein." }, { status: 409 });
  }
  const now = new Date();
  const month = confirmedReceiptDate.slice(0, 7);
  const storageKey = `buchhaltung/${streamFolder(stream)}/${companyFolder(selectedCompany)}/${month}/${crypto.randomUUID()}-${safeFilename(file.name)}`;
  const contentType = "application/pdf";
  let stored = false;
  let insertedReceiptId: number | null = null;
  let attachedSources = false;
  try {
    const [duplicate] = await db.select({ id: receiptUploads.id }).from(receiptUploads).where(eq(receiptUploads.contentSha256, contentSha256)).limit(1);
    if (duplicate) {
      if (bulkUpload.context && d1) await updateBulkProgress(d1, bulkUpload.context.batchId, bulkUpload.context.itemId, "duplicate", null, `Inhaltsdublette von Beleg #${duplicate.id}`).catch(() => undefined);
      return Response.json({ error: user.role === "admin" ? `Dieser Beleg wurde bereits als Beleg #${duplicate.id} gespeichert. Die offene Kontotransaktion bleibt unverändert.` : "Dieser Beleg wurde bereits sicher übermittelt." }, { status: 409 });
    }
    await bucket.put(storageKey, fileBytes, {
      httpMetadata: { contentType },
      customMetadata: {
        workingFilename: file.name,
        company: selectedCompany,
        paymentMethod,
        receiptKind,
        contentSha256,
        uploadedBy: String(user.id),
        canonicalSourceType,
        canonicalPageCount: String(canonicalPdf.pageCount),
        workingCopyVersion: canonicalPdf.workingCopyVersion,
        ocrTextStatus: "present",
      },
    });
    stored = true;
    const cashbookStatus = receiptKind === "business" && stream === "cash_expense" ? "ready_for_dry_run" : "not_applicable";
    const reconciliationStatus = receiptKind === "business" && stream === "account_card" ? "waiting_for_statement" : "not_applicable";
    const [record] = await db.insert(receiptUploads).values({
      storageKey,
      filename: file.name,
      contentType,
      sizeBytes: file.size,
      contentSha256,
      company: selectedCompany,
      receiptKind,
      receiptDate: confirmedReceiptDate,
      vendor: confirmedVendor,
      grossAmountCents: confirmedGrossAmountCents,
      currency: "EUR",
      extractionStatus: "complete",
      documentStream: stream,
      paymentMethod,
      reconciliationStatus,
      cashbookStatus,
      uploadedBy: user.id,
      uploaderDisplayNameSnapshot: importSource ? "Systemimport" : user.displayName.trim() || user.username,
      canonicalSourceType,
      sourceFilenameSnapshot: JSON.stringify(sourceNames).slice(0, 1500),
      canonicalPageCount: canonicalPdf.pageCount,
      scanQualityStatus: "passed",
      canonicalizedAt: now.toISOString(),
      workingCopyVersion: canonicalPdf.workingCopyVersion,
      ocrTextStatus: "present",
      bulkBatchId: bulkUpload.context?.batchId ?? null,
      bulkItemId: bulkUpload.context?.itemId ?? null,
      createdAt: now.toISOString(),
    }).returning();
    insertedReceiptId = record.id;
    if (importSource && importOriginalHash) {
      await db.insert(receiptOriginalSources).values({
        id: crypto.randomUUID(),
        receiptUploadId: record.id,
        storageKey: importSource.storageKey,
        sourceFilename: importSource.filename,
        originalFilename: importSource.filename,
        contentType: importSource.contentType,
        sizeBytes: importSource.sizeBytes,
        contentSha256: importOriginalHash,
        position: 0,
        uploadedBy: user.id,
        sourceProvider: importSource.provider,
        status: "attached",
        expiresAt: null,
        attachedAt: now.toISOString(),
        createdAt: now.toISOString(),
      });
      attachedSources = true;
    }
    for (const source of sourceRows) {
      const attached = await db.update(receiptOriginalSources).set({
        receiptUploadId: record.id,
        status: "attached",
        expiresAt: null,
        attachedAt: now.toISOString(),
      }).where(and(eq(receiptOriginalSources.id, source.id), eq(receiptOriginalSources.status, "staged"), isNull(receiptOriginalSources.receiptUploadId), isNull(receiptOriginalSources.accountCardDocumentId))).returning();
      if (attached.length !== 1) throw new Error("ORIGINAL_SOURCE_ATTACH_CONFLICT");
    }
    attachedSources = true;
    if (receiptKind === "business" && stream === "cash_expense") {
      try {
        await db.insert(cashbookQueue).values({
          receiptUploadId: record.id,
          company: selectedCompany,
          receiptDate: confirmedReceiptDate,
          vendor: confirmedVendor,
          purpose: confirmedVendor,
          amountCents: confirmedGrossAmountCents,
          currency: "EUR",
          status: cashbookStatus,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
      } catch (queueError) {
        throw queueError;
      }
    }
    if (targetTransactionId !== null) {
      const d1 = (env as typeof env & { DB?: D1Database }).DB;
      if (!d1) {
        throw new Error("ACCOUNT_LINK_UNAVAILABLE");
      }
      try {
        await d1.batch([
          d1.prepare(`INSERT INTO receipt_account_matches
            (receipt_upload_id, account_transaction_id, status, confidence_basis, created_by, confirmed_by, confirmed_at, created_at)
            VALUES (?, ?, 'confirmed', 'targeted_admin_upload_exact_amount_currency_date', ?, ?, ?, ?)`)
            .bind(record.id, targetTransactionId, user.id, user.id, now.toISOString(), now.toISOString()),
          d1.prepare("UPDATE accounting_account_transactions SET matching_status = 'matched' WHERE id = ?").bind(targetTransactionId),
          d1.prepare("UPDATE receipt_uploads SET reconciliation_status = 'matched' WHERE id = ?").bind(record.id),
        ]);
      } catch {
        throw new Error("ACCOUNT_LINK_CONFLICT");
      }
    }
    if (importSource) {
      if (importSource.provider === "dropbox") {
        await db.update(dropboxDocumentInbox).set({ receiptDate: confirmedReceiptDate, vendor: confirmedVendor, grossAmountCents: confirmedGrossAmountCents, extractionStatus: "complete", receiptUploadId: record.id, importedAt: now.toISOString() }).where(eq(dropboxDocumentInbox.id, importSource.id));
      } else {
        await db.update(getMyInvoicesDocumentInbox).set({ receiptDate: confirmedReceiptDate, vendor: confirmedVendor, grossAmountCents: confirmedGrossAmountCents, extractionStatus: "complete", receiptUploadId: record.id, importedAt: now.toISOString() }).where(eq(getMyInvoicesDocumentInbox.id, importSource.id));
      }
      if (importSource.contentHash) await db.update(accountingDocumentFingerprints).set({ receiptUploadId: record.id }).where(eq(accountingDocumentFingerprints.sha256, importSource.contentHash));
    }
    if (bulkUpload.context && d1 && bulkItem) {
      await updateBulkProgress(d1, bulkUpload.context.batchId, bulkUpload.context.itemId, "stored", record.id, null).catch((progressError) => {
        console.error("Bulk receipt progress recovery needed", progressError instanceof Error ? progressError.message : String(progressError));
      });
    }
    return Response.json(user.role === "admin" ? { record } : { ok: true }, { status: 201 });
  } catch (error) {
    // Do not leave a file in the protected store without its accounting entry.
    if (stored) await bucket.delete(storageKey).catch(() => undefined);
    if (attachedSources || insertedReceiptId !== null) {
      for (const source of sourceRows) await db.update(receiptOriginalSources).set({ receiptUploadId: null, status: "staged", expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(), attachedAt: null }).where(and(eq(receiptOriginalSources.id, source.id), eq(receiptOriginalSources.receiptUploadId, insertedReceiptId ?? -1))).catch(() => undefined);
    }
    if (insertedReceiptId !== null) await db.delete(receiptUploads).where(eq(receiptUploads.id, insertedReceiptId)).catch(() => undefined);
    if (bulkUpload.context && d1) await updateBulkProgress(d1, bulkUpload.context.batchId, bulkUpload.context.itemId, "failed", null, "Upload fehlgeschlagen; sicher erneut versuchbar.").catch(() => undefined);
    if (error instanceof Error && error.message.startsWith("ACCOUNT_LINK_")) return Response.json({ error: "Die eindeutige Kontoverknüpfung konnte nicht bestätigt werden. Die offene Zeile bleibt bestehen; bitte Ansicht aktualisieren." }, { status: 409 });
    console.error("Receipt upload failed", error instanceof Error ? error.message : String(error));
    return Response.json({ error: "Der Beleg konnte nicht gespeichert werden. Bitte wähle ihn erneut aus und versuche es noch einmal." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen ungebookte Belege löschen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { id?: unknown; filename?: unknown; grossAmountCents?: unknown };
  const id = Number(payload.id);
  if (!Number.isInteger(id) || id < 1 || typeof payload.filename !== "string") return Response.json({ error: "Ungültige Löschbestätigung." }, { status: 400 });
  const db = getDb();
  const [record] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
  if (!record) return Response.json({ error: "Der Beleg wurde nicht gefunden." }, { status: 404 });
  const [[protectedQueue], [protectedMatch], [protectedHandoff]] = await Promise.all([
    db.select().from(cashbookQueue).where(eq(cashbookQueue.receiptUploadId, id)).limit(1),
    db.select().from(receiptAccountMatches).where(and(eq(receiptAccountMatches.receiptUploadId, id), inArray(receiptAccountMatches.status, ["proposed", "confirmed"]))).limit(1),
    db.select().from(cashbookHandoffItems).where(and(eq(cashbookHandoffItems.receiptUploadId, id), inArray(cashbookHandoffItems.status, ["prepared", "in_progress", "booked"]))).limit(1),
  ]);
  if (protectedQueue && (protectedQueue.status === "booked" || protectedQueue.status === "in_progress" || protectedQueue.postedAt || protectedQueue.claimedAt)) return Response.json({ error: "Die Zahlungsart ist geschützt: Der Beleg ist gebucht oder gerade in Übergabe." }, { status: 409 });
  if (protectedMatch) return Response.json({ error: "Die Zahlungsart ist geschützt: Der Beleg ist bereits einer Kontotransaktion zugeordnet." }, { status: 409 });
  if (protectedHandoff) return Response.json({ error: "Art und Zahlungsart sind geschützt: Für diesen Beleg existiert ein aktiver oder bestätigter enforePOS-Auftrag." }, { status: 409 });
  const confirmedAmount = payload.grossAmountCents === null ? null : Number(payload.grossAmountCents);
  if (payload.filename !== record.filename || confirmedAmount !== record.grossAmountCents) return Response.json({ error: "Belegname oder Betrag haben sich geändert. Bitte Liste aktualisieren und erneut bestätigen." }, { status: 409 });

  const [[queue], [match], [fingerprint], [dropboxSource], [gmiSource], [handoffItem], originalSources] = await Promise.all([
    db.select().from(cashbookQueue).where(eq(cashbookQueue.receiptUploadId, id)).limit(1),
    db.select().from(receiptAccountMatches).where(eq(receiptAccountMatches.receiptUploadId, id)).limit(1),
    db.select().from(accountingDocumentFingerprints).where(eq(accountingDocumentFingerprints.receiptUploadId, id)).limit(1),
    db.select().from(dropboxDocumentInbox).where(eq(dropboxDocumentInbox.receiptUploadId, id)).limit(1),
    db.select().from(getMyInvoicesDocumentInbox).where(eq(getMyInvoicesDocumentInbox.receiptUploadId, id)).limit(1),
    db.select().from(cashbookHandoffItems).where(eq(cashbookHandoffItems.receiptUploadId, id)).limit(1),
    db.select().from(receiptOriginalSources).where(eq(receiptOriginalSources.receiptUploadId, id)),
  ]);
  if (match) return Response.json({ error: "Löschen geschützt: Der Beleg ist bereits einer Kontotransaktion zugeordnet." }, { status: 409 });
  if (fingerprint || dropboxSource || gmiSource) return Response.json({ error: "Löschen geschützt: Der Beleg ist mit einem importierten Original verknüpft." }, { status: 409 });
  if (handoffItem) return Response.json({ error: "Löschen geschützt: Für den Beleg existiert bereits ein protokollierter enforePOS-Übergabeversuch." }, { status: 409 });
  if (queue && (queue.status === "booked" || queue.status === "in_progress" || queue.postedAt || queue.externalReference || queue.claimedAt || queue.dryRunAt)) {
    return Response.json({ error: "Löschen geschützt: Der Barbeleg ist bereits gebucht oder für die Übergabe gesperrt." }, { status: 409 });
  }

  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!bucket || !d1) return Response.json({ error: "Belegspeicher oder Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const workingCopy = await bucket.get(record.storageKey);
  if (!workingCopy) return Response.json({ error: "Löschen gestoppt: Die PDF-Arbeitsfassung ist im geschützten Speicher nicht auffindbar." }, { status: 409 });
  const workingBytes = await workingCopy.arrayBuffer();
  const protectedSources: Array<{ row: typeof receiptOriginalSources.$inferSelect; bytes: ArrayBuffer; httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> }> = [];
  for (const source of originalSources) {
    const object = await bucket.get(source.storageKey);
    if (!object) return Response.json({ error: "Löschen gestoppt: Mindestens eine revisionssichere Originalquelle fehlt; Metadaten blieben unverändert." }, { status: 409 });
    const metadata = object as unknown as { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> };
    protectedSources.push({ row: source, bytes: await object.arrayBuffer(), httpMetadata: metadata.httpMetadata, customMetadata: metadata.customMetadata });
  }
  const deletedAt = new Date().toISOString();
  try {
    await bucket.delete(record.storageKey);
    for (const source of protectedSources) await bucket.delete(source.row.storageKey);
  } catch {
    const workingMetadata = workingCopy as unknown as { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> };
    await bucket.put(record.storageKey, workingBytes, { httpMetadata: workingMetadata.httpMetadata, customMetadata: workingMetadata.customMetadata }).catch(() => undefined);
    for (const source of protectedSources) await bucket.put(source.row.storageKey, source.bytes, { httpMetadata: source.httpMetadata, customMetadata: source.customMetadata }).catch(() => undefined);
    return Response.json({ error: "Löschen gestoppt: Arbeitsfassung oder Originalquelle konnte nicht sicher entfernt werden; Metadaten blieben unverändert." }, { status: 503 });
  }
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO receipt_deletion_audit
        (receipt_upload_id, filename, company, gross_amount_cents, currency, deleted_by, deleted_at, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'admin_confirmed_unposted_receipt')`)
        .bind(record.id, record.filename, record.company, record.grossAmountCents, record.currency, user.id, deletedAt),
      d1.prepare("DELETE FROM cashbook_queue WHERE receipt_upload_id = ?").bind(id),
      d1.prepare("DELETE FROM receipt_account_matches WHERE receipt_upload_id = ?").bind(id),
      d1.prepare("DELETE FROM receipt_original_sources WHERE receipt_upload_id = ?").bind(id),
      d1.prepare("DELETE FROM receipt_uploads WHERE id = ?").bind(id),
    ]);
  } catch (error) {
    const workingMetadata = workingCopy as unknown as { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> };
    const restoredWorking = await bucket.put(record.storageKey, workingBytes, { httpMetadata: workingMetadata.httpMetadata, customMetadata: workingMetadata.customMetadata }).then(() => true).catch(() => false);
    const restoredSources = (await Promise.all(protectedSources.map((source) => bucket.put(source.row.storageKey, source.bytes, { httpMetadata: source.httpMetadata, customMetadata: source.customMetadata }).then(() => true).catch(() => false)))).every(Boolean);
    const restored = restoredWorking && restoredSources;
    console.error("Receipt deletion rolled back", error instanceof Error ? error.message : String(error));
    return Response.json({ error: restored ? "Die Löschung wurde nicht abgeschlossen; die Originaldatei wurde wiederhergestellt." : "Die Löschung wurde nicht abgeschlossen und benötigt eine Speicherprüfung; die D1-Metadaten blieben erhalten." }, { status: 500 });
  }
  return Response.json({ ok: true, deletedReceiptId: id, deletedAt });
}

export async function PATCH(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen die Zahlungsart eines Belegs ändern." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { id?: unknown; paymentMethod?: unknown; receiptKind?: unknown };
  const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
  const requestedPaymentMethod = payload.paymentMethod === undefined ? null : parsePaymentSelection(payload.paymentMethod);
  const requestedReceiptKind = payload.receiptKind === undefined ? null : parseReceiptKind(typeof payload.receiptKind === "string" ? payload.receiptKind : null);
  if (!Number.isInteger(id) || id < 1 || (payload.paymentMethod !== undefined && !requestedPaymentMethod) || (payload.receiptKind !== undefined && !requestedReceiptKind)) {
    return Response.json({ error: "Ungültiger Beleg, Zahlungsart oder Art." }, { status: 400 });
  }
  const db = getDb();
  const [record] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
  if (!record) return Response.json({ error: "Der Beleg wurde nicht gefunden." }, { status: 404 });
  const paymentMethod = requestedPaymentMethod ?? normalizeStoredPayment(record.paymentMethod);
  const receiptKind: ReceiptKind = requestedReceiptKind ?? (record.receiptKind === "private" ? "private" : "business");
  const [[protectedQueue], [protectedMatch], [protectedHandoff]] = await Promise.all([
    db.select().from(cashbookQueue).where(eq(cashbookQueue.receiptUploadId, id)).limit(1),
    db.select().from(receiptAccountMatches).where(and(eq(receiptAccountMatches.receiptUploadId, id), inArray(receiptAccountMatches.status, ["proposed", "confirmed"]))).limit(1),
    db.select().from(cashbookHandoffItems).where(and(eq(cashbookHandoffItems.receiptUploadId, id), inArray(cashbookHandoffItems.status, ["prepared", "in_progress", "booked"]))).limit(1),
  ]);
  if (protectedQueue && (protectedQueue.status === "booked" || protectedQueue.status === "in_progress" || protectedQueue.postedAt || protectedQueue.claimedAt)) return Response.json({ error: "Die Zahlungsart ist geschützt: Der Beleg ist gebucht oder gerade in Übergabe." }, { status: 409 });
  if (protectedMatch) return Response.json({ error: "Die Zahlungsart ist geschützt: Der Beleg ist bereits einer Kontotransaktion zugeordnet." }, { status: 409 });
  if (protectedHandoff) return Response.json({ error: "Art und Zahlungsart sind geschützt: Für diesen Beleg existiert ein aktiver oder bestätigter enforePOS-Auftrag." }, { status: 409 });
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const now = new Date().toISOString();
  const stream: ReceiptStream = receiptKind === "private" || paymentMethod === "unassigned" ? "general" : paymentMethod === "cash" ? "cash_expense" : "account_card";

  if (receiptKind === "private") {
    await d1.batch([
      d1.prepare(`UPDATE receipt_uploads
        SET receipt_kind = 'private', document_stream = 'general', payment_method = ?, reconciliation_status = 'not_applicable', cashbook_status = 'not_applicable'
        WHERE id = ?`).bind(paymentMethod, id),
      d1.prepare("DELETE FROM cashbook_queue WHERE receipt_upload_id = ?").bind(id),
    ]);
    const [updated] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
    return Response.json({ record: updated });
  }

  if (paymentMethod === "unassigned") {
    await d1.batch([
      d1.prepare(`UPDATE receipt_uploads
        SET receipt_kind = 'business', document_stream = 'general', payment_method = 'unassigned', reconciliation_status = 'not_applicable', cashbook_status = 'not_applicable'
        WHERE id = ?`).bind(id),
      d1.prepare("DELETE FROM cashbook_queue WHERE receipt_upload_id = ?").bind(id),
    ]);
    const [updated] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
    return Response.json({ record: updated });
  }

  if (paymentMethod === "cash") {
    const cashbookStatus = record.extractionStatus === "complete" ? "ready_for_dry_run" : "needs_review";
    await d1.batch([
      d1.prepare(`UPDATE receipt_uploads
        SET receipt_kind = 'business', document_stream = ?, payment_method = ?, reconciliation_status = 'not_applicable', cashbook_status = ?
        WHERE id = ?`).bind(stream, paymentMethod, cashbookStatus, id),
      d1.prepare(`INSERT INTO cashbook_queue
        (receipt_upload_id, company, receipt_date, vendor, purpose, amount_cents, currency, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(receipt_upload_id) DO UPDATE SET
          company = excluded.company,
          receipt_date = excluded.receipt_date,
          vendor = excluded.vendor,
          purpose = excluded.purpose,
          amount_cents = excluded.amount_cents,
          currency = excluded.currency,
          status = excluded.status,
          last_error = NULL,
          updated_at = excluded.updated_at`)
        .bind(id, record.company, record.receiptDate, record.vendor, record.vendor, record.grossAmountCents, record.currency, cashbookStatus, now, now),
    ]);
  } else {
    const reconciliationStatus = record.extractionStatus === "complete" ? "waiting_for_statement" : "needs_review";
    await d1.batch([
      d1.prepare(`UPDATE receipt_uploads
        SET receipt_kind = 'business', document_stream = ?, payment_method = ?, reconciliation_status = ?, cashbook_status = 'not_applicable'
        WHERE id = ?`).bind(stream, paymentMethod, reconciliationStatus, id),
      d1.prepare("DELETE FROM cashbook_queue WHERE receipt_upload_id = ?").bind(id),
    ]);
  }

  const [updated] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
  return Response.json({ record: updated });
}

export async function PUT(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Belege erneut auslesen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { id?: unknown };
  const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Ungültiger Beleg." }, { status: 400 });
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
  const db = getDb();
  const [record] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
  if (!record) return Response.json({ error: "Der Beleg wurde nicht gefunden." }, { status: 404 });
  const [[protectedQueue], [protectedMatch], [protectedHandoff]] = await Promise.all([
    db.select().from(cashbookQueue).where(eq(cashbookQueue.receiptUploadId, id)).limit(1),
    db.select().from(receiptAccountMatches).where(and(eq(receiptAccountMatches.receiptUploadId, id), inArray(receiptAccountMatches.status, ["proposed", "confirmed"]))).limit(1),
    db.select().from(cashbookHandoffItems).where(and(eq(cashbookHandoffItems.receiptUploadId, id), inArray(cashbookHandoffItems.status, ["prepared", "in_progress", "booked"]))).limit(1),
  ]);
  if (protectedQueue && (protectedQueue.status === "booked" || protectedQueue.status === "in_progress" || protectedQueue.postedAt || protectedQueue.claimedAt)) return Response.json({ error: "Der Beleg ist gebucht oder gerade in Übergabe und darf nicht erneut ausgelesen werden." }, { status: 409 });
  if (protectedMatch) return Response.json({ error: "Der Beleg ist bereits einer Kontotransaktion zugeordnet und darf nicht automatisch verändert werden." }, { status: 409 });
  if (protectedHandoff) return Response.json({ error: "Der Beleg gehört zu einem aktiven oder bestätigten enforePOS-Auftrag und darf nicht erneut ausgelesen werden." }, { status: 409 });
  const object = await bucket.get(record.storageKey);
  if (!object) return Response.json({ error: "Die Originaldatei wurde nicht gefunden." }, { status: 404 });
  const file = new File([await object.arrayBuffer()], record.filename, { type: record.contentType });
  const extraction = await extractReceipt(file, env.OPENAI_API_KEY);
  const [updated] = await db.update(receiptUploads).set({
    receiptDate: extraction.receiptDate,
    vendor: extraction.vendor,
    grossAmountCents: extraction.grossAmountCents,
    currency: extraction.currency,
    extractionStatus: extraction.status,
  }).where(eq(receiptUploads.id, id)).returning();
  if (updated.receiptKind === "business" && updated.documentStream === "cash_expense" && updated.paymentMethod === "cash") {
    const status = extraction.status === "complete" ? "ready_for_dry_run" : "needs_review";
    await db.update(receiptUploads).set({ cashbookStatus: status }).where(eq(receiptUploads.id, id));
    await db.update(cashbookQueue).set({
      receiptDate: extraction.receiptDate,
      vendor: extraction.vendor,
      purpose: extraction.vendor,
      amountCents: extraction.grossAmountCents,
      currency: extraction.currency,
      status,
      lastError: null,
      updatedAt: new Date().toISOString(),
    }).where(eq(cashbookQueue.receiptUploadId, id));
  }
  if (updated.receiptKind === "business" && updated.documentStream === "account_card" && ["bank_transfer", "debit_card", "credit_card", "bank_account", "ec_card", "visa", "other_card"].includes(updated.paymentMethod)) {
    const reconciliationStatus = extraction.status === "complete" ? "waiting_for_statement" : "needs_review";
    await db.update(receiptUploads).set({ reconciliationStatus }).where(eq(receiptUploads.id, id));
  }
  return Response.json({ record: updated });
}
