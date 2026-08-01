import { env } from "cloudflare:workers";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { assertSameOriginMutation } from "../../../../../db/accounting-company-scope";
import { getDb } from "../../../../../db";
import { extractReceipt, parseReceiptDate } from "../../../../../db/receipt-extraction";
import { validateCanonicalReceiptPdf } from "../../../../../db/canonical-receipt-pdf";
import { accountCardDocuments, receiptOriginalSources } from "../../../../../db/schema";

type AccountCompany = "Restaurant" | "Apartments";
type DocumentKind = "account_statement" | "credit_card_statement" | "online_transfer_document";
const companies = new Set<AccountCompany>(["Restaurant", "Apartments"]);
const kinds = new Set<DocumentKind>(["account_statement", "credit_card_statement", "online_transfer_document"]);
const hashPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9-]{16,64}$/i;

function parseCompany(value: string | null): AccountCompany | null {
  return value && companies.has(value as AccountCompany) ? value as AccountCompany : null;
}

function parseKind(value: string | null): DocumentKind | null {
  return value && kinds.has(value as DocumentKind) ? value as DocumentKind : null;
}

function sourceNames(value: string | null) {
  if (!value) return [];
  try { return decodeURIComponent(value).split("\n").map((item) => item.trim().slice(0, 220)).filter(Boolean).slice(0, 25); } catch { return []; }
}

function safeFilename(value: string) {
  const cleaned = value.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
  return cleaned || "konto-dokument.pdf";
}

function validPeriod(start: string | null, end: string | null) {
  if (!start && !end) return { start: null, end: null };
  const normalizedStart = parseReceiptDate(start);
  const normalizedEnd = parseReceiptDate(end);
  return normalizedStart && normalizedEnd && normalizedStart <= normalizedEnd ? { start: normalizedStart, end: normalizedEnd } : null;
}

async function sha256(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Konto- und Kartenunterlagen hochladen." }, { status: 403 });
  try { assertSameOriginMutation(request); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Sicherheitsprüfung fehlgeschlagen." }, { status: 403 }); }
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const company = parseCompany(url.searchParams.get("company"));
  const documentKind = parseKind(url.searchParams.get("documentKind"));
  if (!company || !documentKind || (action !== "extract" && action !== "save")) return Response.json({ error: "Firma, Dokumentart oder Aktion ist ungültig." }, { status: 400 });

  const filename = (() => { try { return decodeURIComponent(request.headers.get("x-receipt-filename") ?? "konto-dokument.pdf"); } catch { return "konto-dokument.pdf"; } })();
  const sourceType = request.headers.get("x-receipt-source-type");
  const qualityStatus = request.headers.get("x-receipt-quality-status");
  const declaredPageCount = Number(request.headers.get("x-receipt-page-count"));
  const originalNames = sourceNames(request.headers.get("x-receipt-source-filenames"));
  const originalSourceIds = (request.headers.get("x-receipt-original-source-ids") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (sourceType !== "existing_pdf" && sourceType !== "scanned_images") return Response.json({ error: "Die lokale PDF-Normalisierung fehlt." }, { status: 400 });
  if (qualityStatus !== "passed") return Response.json({ error: "Das Dokument hat die Lesbarkeitsprüfung nicht bestanden." }, { status: 422 });
  const bytes = await request.arrayBuffer().catch(() => null);
  if (!bytes) return Response.json({ error: "Das Dokument konnte nicht gelesen werden." }, { status: 400 });
  let canonical: Awaited<ReturnType<typeof validateCanonicalReceiptPdf>>;
  try { canonical = await validateCanonicalReceiptPdf(bytes, filename, request.headers.get("content-type") ?? ""); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Das kanonische PDF ist ungültig." }, { status: 400 }); }
  if (!Number.isInteger(declaredPageCount) || declaredPageCount !== canonical.pageCount) return Response.json({ error: "Die bestätigte Seitenzahl stimmt nicht mit dem PDF überein." }, { status: 400 });
  if (sourceType === "existing_pdf" && (originalNames.length !== 1 || !originalNames[0].toLowerCase().endsWith(".pdf"))) return Response.json({ error: "Die PDF-Originalquelle ist nicht eindeutig." }, { status: 400 });
  if (sourceType === "scanned_images" && originalNames.length !== canonical.pageCount) return Response.json({ error: "Bildquellen und PDF-Seiten sind nicht eindeutig zugeordnet." }, { status: 400 });

  if (action === "extract") {
    const extraction = await extractReceipt(new File([bytes], filename, { type: "application/pdf" }), env.OPENAI_API_KEY);
    return Response.json({ extraction: {
      documentDate: extraction.receiptDate,
      periodStart: extraction.periodStart,
      periodEnd: extraction.periodEnd,
      description: extraction.documentTitle ?? extraction.vendor,
      reference: extraction.documentReference,
      ocrText: extraction.ocrText,
      status: extraction.ocrText && (extraction.receiptDate || (extraction.periodStart && extraction.periodEnd)) ? "complete" : "review",
    } });
  }

  if (!canonical.ocrTextPresent) return Response.json({ error: "Die zuverlässige OCR-Textschicht fehlt. Das Dokument wurde nicht gespeichert." }, { status: 422 });
  if (originalSourceIds.length !== originalNames.length || originalSourceIds.some((id) => !idPattern.test(id))) return Response.json({ error: "Die revisionssicheren Originalquellen fehlen oder sind unvollständig." }, { status: 409 });
  const documentDate = url.searchParams.get("documentDate") ? parseReceiptDate(url.searchParams.get("documentDate")) : null;
  const period = validPeriod(url.searchParams.get("periodStart"), url.searchParams.get("periodEnd"));
  const description = (url.searchParams.get("description") ?? "").trim().slice(0, 240);
  if (url.searchParams.get("documentDate") && !documentDate) return Response.json({ error: "Das Dokumentdatum ist ungültig." }, { status: 400 });
  if (!period) return Response.json({ error: "Der Abrechnungszeitraum ist unvollständig oder ungültig." }, { status: 400 });
  if (!documentDate && !period.start) return Response.json({ error: "Bitte bestätige Dokumentdatum oder vollständigen Zeitraum." }, { status: 400 });
  if (description.length < 2) return Response.json({ error: "Bitte bestätige eine kurze Dokumentbeschreibung." }, { status: 400 });

  const db = getDb();
  const sourceRows = await db.select().from(receiptOriginalSources).where(inArray(receiptOriginalSources.id, originalSourceIds));
  sourceRows.sort((left, right) => left.position - right.position);
  const now = new Date();
  const nowIso = now.toISOString();
  const sourcesValid = sourceRows.length === originalNames.length && sourceRows.every((source, index) => (
    source.uploadedBy === user.id
    && source.sourceFilename === originalNames[index]
    && source.position === index
    && source.status === "staged"
    && source.receiptUploadId === null
    && source.accountCardDocumentId === null
    && source.expiresAt !== null
    && source.expiresAt >= nowIso
  ));
  if (!sourcesValid) return Response.json({ error: "Die Originalquellen sind abgelaufen oder bereits einem anderen Dokument zugeordnet." }, { status: 409 });
  const contentSha256 = await sha256(bytes);
  if (!hashPattern.test(contentSha256)) return Response.json({ error: "Die Dokumentprüfsumme ist ungültig." }, { status: 400 });
  const [duplicate] = await db.select({ id: accountCardDocuments.id }).from(accountCardDocuments).where(eq(accountCardDocuments.contentSha256, contentSha256)).limit(1);
  if (duplicate) return Response.json({ error: "Diese Konto- oder Kartenunterlage wurde bereits gespeichert." }, { status: 409 });
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!bucket || !d1) return Response.json({ error: "Der geschützte Dokumentenspeicher ist gerade nicht verfügbar." }, { status: 503 });
  const id = crypto.randomUUID();
  const folder = company === "Restaurant" ? "robertinos" : "city-apartments";
  const storageKey = `buchhaltung/konto-und-karte/${folder}/${documentKind}/${nowIso.slice(0, 7)}/${id}-${safeFilename(filename)}`;
  let stored = false;
  try {
    await bucket.put(storageKey, bytes, { httpMetadata: { contentType: "application/pdf" }, customMetadata: { company, documentKind, contentSha256, workingCopyVersion: "sw-v2", uploadedBy: String(user.id) } });
    stored = true;
    const placeholders = originalSourceIds.map(() => "?").join(",");
    const insert = d1.prepare(`INSERT INTO account_card_documents
      (id, company, document_kind, storage_key, filename, content_type, size_bytes, content_sha256, document_date, period_start, period_end, description, extraction_status, source_filenames, canonical_page_count, scan_quality_status, working_copy_version, ocr_text_status, uploaded_by, uploader_display_name_snapshot, created_at)
      SELECT ?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?, 'complete', ?, ?, 'passed', 'sw-v2', 'present', ?, ?, ?
      WHERE (SELECT COUNT(*) FROM receipt_original_sources WHERE id IN (${placeholders}) AND uploaded_by = ? AND status = 'staged' AND receipt_upload_id IS NULL AND account_card_document_id IS NULL AND expires_at >= ?) = ?`)
      .bind(id, company, documentKind, storageKey, filename, bytes.byteLength, contentSha256, documentDate, period.start, period.end, description, JSON.stringify(originalNames), canonical.pageCount, user.id, user.displayName.trim() || user.username, nowIso, ...originalSourceIds, user.id, nowIso, originalSourceIds.length);
    const attach = originalSourceIds.map((sourceId) => d1.prepare(`UPDATE receipt_original_sources SET account_card_document_id = ?, status = 'attached', expires_at = NULL, attached_at = ?
      WHERE id = ? AND uploaded_by = ? AND status = 'staged' AND receipt_upload_id IS NULL AND account_card_document_id IS NULL`)
      .bind(id, nowIso, sourceId, user.id));
    const results = await d1.batch([insert, ...attach]) as Array<{ meta?: { changes?: number } }>;
    if (Number(results[0]?.meta?.changes ?? 0) !== 1 || results.slice(1).some((result) => Number(result.meta?.changes ?? 0) !== 1)) throw new Error("SOURCE_ATTACH_CONFLICT");
    return Response.json({ document: { id, company, documentKind, filename, documentDate, periodStart: period.start, periodEnd: period.end, description, createdAt: nowIso } }, { status: 201 });
  } catch (error) {
    if (stored) await bucket.delete(storageKey).catch(() => undefined);
    if (error instanceof Error && error.message === "SOURCE_ATTACH_CONFLICT") return Response.json({ error: "Die Originalquellen wurden parallel verändert. Bitte neu auswählen." }, { status: 409 });
    return Response.json({ error: "Die Konto- oder Kartenunterlage konnte nicht sicher gespeichert werden." }, { status: 500 });
  }
}
