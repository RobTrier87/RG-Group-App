import { env } from "cloudflare:workers";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../../../db";
import { getSessionUser } from "../../../db/auth";
import { parseReceiptDate } from "../../../db/receipt-extraction";
import { receiptBulkUploadBatches, receiptBulkUploadItems, receiptUploads } from "../../../db/schema";

type Company = "Restaurant" | "Apartments" | "Buchhaltung";
type PaymentMethod = "cash" | "bank_transfer" | "debit_card" | "credit_card";
type ReceiptKind = "business" | "private";
type SourceType = "existing_pdf" | "scanned_images";

const companies = new Set<Company>(["Restaurant", "Apartments", "Buchhaltung"]);
const paymentMethods = new Set<PaymentMethod>(["cash", "bank_transfer", "debit_card", "credit_card"]);
const receiptKinds = new Set<ReceiptKind>(["business", "private"]);
const sourceTypes = new Set<SourceType>(["existing_pdf", "scanned_images"]);
const hashPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const maxItems = 80;

type PreflightItem = {
  id: string;
  contentSha256: string;
  company: Company;
  receiptDate: string | null;
  vendor: string | null;
  grossAmountCents: number | null;
};

type ConfirmItem = {
  id: string;
  position: number;
  idempotencyKey: string;
  sourceFilename: string;
  canonicalFilename: string;
  contentSha256: string;
  company: Company;
  receiptKind: ReceiptKind;
  paymentMethod: PaymentMethod;
  receiptDate: string;
  vendor: string;
  grossAmountCents: number;
  canonicalSourceType: SourceType;
  sourceFilenames: string[];
  canonicalPageCount: number;
  scanQualityStatus: "passed";
  possibleMultipleReceipts?: boolean;
  confirmSingleReceipt?: boolean;
  acknowledgePossibleDuplicate?: boolean;
};

function normalizeVendor(value: string | null) {
  return (value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function validPreflightItem(value: unknown): value is PreflightItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PreflightItem>;
  return typeof item.id === "string" && item.id.length <= 80
    && typeof item.contentSha256 === "string" && hashPattern.test(item.contentSha256)
    && typeof item.company === "string" && companies.has(item.company as Company)
    && (item.receiptDate === null || parseReceiptDate(item.receiptDate) !== null)
    && (item.vendor === null || (typeof item.vendor === "string" && item.vendor.trim().length <= 180))
    && (item.grossAmountCents === null || (Number.isInteger(item.grossAmountCents) && Number(item.grossAmountCents) >= 0));
}

function validConfirmItem(value: unknown): value is ConfirmItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ConfirmItem>;
  return typeof item.id === "string" && idPattern.test(item.id)
    && Number.isInteger(item.position) && Number(item.position) >= 0 && Number(item.position) < maxItems
    && typeof item.idempotencyKey === "string" && hashPattern.test(item.idempotencyKey)
    && typeof item.sourceFilename === "string" && item.sourceFilename.trim().length > 0 && item.sourceFilename.length <= 500
    && typeof item.canonicalFilename === "string" && item.canonicalFilename.toLowerCase().endsWith(".pdf") && item.canonicalFilename.length <= 220
    && typeof item.contentSha256 === "string" && hashPattern.test(item.contentSha256)
    && typeof item.company === "string" && companies.has(item.company as Company)
    && typeof item.receiptKind === "string" && receiptKinds.has(item.receiptKind as ReceiptKind)
    && typeof item.paymentMethod === "string" && paymentMethods.has(item.paymentMethod as PaymentMethod)
    && parseReceiptDate(item.receiptDate) !== null
    && typeof item.vendor === "string" && item.vendor.trim().length >= 2 && item.vendor.trim().length <= 180
    && Number.isInteger(item.grossAmountCents) && Number(item.grossAmountCents) >= 0
    && typeof item.canonicalSourceType === "string" && sourceTypes.has(item.canonicalSourceType as SourceType)
    && Array.isArray(item.sourceFilenames) && item.sourceFilenames.length >= 1 && item.sourceFilenames.length <= 25
    && item.sourceFilenames.every((name) => typeof name === "string" && name.trim().length > 0 && name.length <= 500)
    && Number.isInteger(item.canonicalPageCount) && Number(item.canonicalPageCount) >= 1 && Number(item.canonicalPageCount) <= 25
    && item.scanQualityStatus === "passed"
    && (!item.possibleMultipleReceipts || item.confirmSingleReceipt === true);
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function duplicateChecks(items: PreflightItem[]) {
  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!d1) throw new Error("DB_UNAVAILABLE");
  // One JSON-bound query keeps the exact 80-document boundary below both the
  // D1 query-count and bound-parameter limits.
  const serialized = JSON.stringify(items.map((item) => ({
    id: item.id,
    hash: item.contentSha256,
    company: item.company,
    receiptDate: item.receiptDate,
    grossAmountCents: item.grossAmountCents,
  })));
  const result = await d1.prepare(`WITH input AS (
      SELECT
        json_extract(value, '$.id') AS input_id,
        json_extract(value, '$.hash') AS input_hash,
        json_extract(value, '$.company') AS input_company,
        json_extract(value, '$.receiptDate') AS input_date,
        CASE WHEN json_type(value, '$.grossAmountCents') IN ('integer', 'real')
          THEN CAST(json_extract(value, '$.grossAmountCents') AS INTEGER) ELSE NULL END AS input_amount
      FROM json_each(?)
    ), matches AS (
      SELECT input.input_id, input.input_hash, receipt_uploads.id AS receipt_id,
        receipt_uploads.content_sha256, receipt_uploads.vendor,
        CASE WHEN receipt_uploads.content_sha256 = input.input_hash THEN 1 ELSE 0 END AS exact_match,
        ROW_NUMBER() OVER (
          PARTITION BY input.input_id,
            CASE WHEN receipt_uploads.content_sha256 = input.input_hash THEN 1 ELSE 0 END
          ORDER BY receipt_uploads.id DESC
        ) AS match_rank
      FROM input
      JOIN receipt_uploads ON receipt_uploads.content_sha256 = input.input_hash
        OR (
          input.input_date IS NOT NULL AND input.input_amount IS NOT NULL
          AND receipt_uploads.company = input.input_company
          AND receipt_uploads.receipt_date = input.input_date
          AND receipt_uploads.gross_amount_cents = input.input_amount
        )
    )
    SELECT input_id, input_hash, receipt_id, content_sha256, vendor, exact_match
    FROM matches WHERE exact_match = 1 OR match_rank <= 10`)
    .bind(serialized)
    .all() as { results: Array<{ input_id: string; input_hash: string; receipt_id: number; content_sha256: string | null; vendor: string | null; exact_match: number }> };
  const matchesByInput = new Map<string, typeof result.results>();
  for (const row of result.results) matchesByInput.set(row.input_id, [...(matchesByInput.get(row.input_id) ?? []), row]);
  return items.map((item) => {
    const matches = matchesByInput.get(item.id) ?? [];
    const exactReceiptId = matches.find((row) => row.exact_match === 1)?.receipt_id ?? null;
    const normalizedVendor = normalizeVendor(item.vendor);
    const semanticReceiptId = exactReceiptId ? null : matches.find((row) => row.exact_match !== 1 && normalizeVendor(row.vendor) === normalizedVendor)?.receipt_id ?? null;
    return {
      id: item.id,
      duplicateKind: exactReceiptId ? "exact" : semanticReceiptId ? "possible_semantic" : "none",
      existingReceiptId: exactReceiptId ?? semanticReceiptId,
    };
  });
}

async function batchSnapshot(batchId: string, createdBy: number) {
  const db = getDb();
  const [batch] = await db.select().from(receiptBulkUploadBatches).where(eq(receiptBulkUploadBatches.id, batchId)).limit(1);
  if (!batch || batch.createdBy !== createdBy) return null;
  const items = await db.select().from(receiptBulkUploadItems).where(eq(receiptBulkUploadItems.batchId, batchId)).orderBy(asc(receiptBulkUploadItems.position));
  return { batch, items };
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Der Massenupload ist ausschließlich für Administratoren verfügbar." }, { status: 403 });
  const batchId = new URL(request.url).searchParams.get("batchId") ?? "";
  if (!idPattern.test(batchId)) return Response.json({ error: "Ungültiger Batch." }, { status: 400 });
  const snapshot = await batchSnapshot(batchId, user.id);
  if (!snapshot) return Response.json({ error: "Batch nicht gefunden." }, { status: 404 });
  return Response.json(snapshot, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Der Massenupload ist ausschließlich für Administratoren verfügbar." }, { status: 403 });
  const payload = await request.json().catch(() => null) as { action?: unknown; batchId?: unknown; items?: unknown } | null;
  if (!payload || !Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > maxItems) {
    return Response.json({ error: `Ein Batch muss zwischen 1 und ${maxItems} Belegen enthalten.` }, { status: 400 });
  }

  if (payload.action === "preflight") {
    if (!payload.items.every(validPreflightItem)) return Response.json({ error: "Die persistenzfreie Prüfliste enthält ungültige Werte." }, { status: 400 });
    const hashCounts = new Map<string, number>();
    for (const item of payload.items) hashCounts.set(item.contentSha256, (hashCounts.get(item.contentSha256) ?? 0) + 1);
    const duplicateIds = new Set(payload.items.filter((item) => (hashCounts.get(item.contentSha256) ?? 0) > 1).map((item) => item.id));
    try {
      const checks = await duplicateChecks(payload.items);
      return Response.json({
        results: checks.map((check) => duplicateIds.has(check.id) ? { ...check, duplicateKind: "within_batch", existingReceiptId: null } : check),
        persisted: false,
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      console.error("Receipt bulk preflight failed", error instanceof Error ? error.message : String(error));
      return Response.json({ error: "Die Dublettenprüfung ist momentan nicht erreichbar; gespeichert wurde nichts." }, { status: 503 });
    }
  }

  if (payload.action !== "confirm" || typeof payload.batchId !== "string" || !idPattern.test(payload.batchId)) {
    return Response.json({ error: "Ungültige Batch-Bestätigung." }, { status: 400 });
  }
  if (!payload.items.every(validConfirmItem)) return Response.json({ error: "Mindestens ein Beleg ist noch unvollständig oder nicht bestätigt." }, { status: 400 });
  const items = payload.items as ConfirmItem[];
  if (new Set(items.map((item) => item.position)).size !== items.length || new Set(items.map((item) => item.id)).size !== items.length || new Set(items.map((item) => item.idempotencyKey)).size !== items.length || new Set(items.map((item) => item.contentSha256)).size !== items.length) {
    return Response.json({ error: "Doppelte Batch-Position, ID, Idempotenz-ID oder Datei erkannt." }, { status: 409 });
  }
  const manifest = items.map((item) => ({ ...item, vendor: item.vendor.trim(), sourceFilenames: item.sourceFilenames.map((name) => name.trim()) })).sort((a, b) => a.position - b.position);
  const manifestHash = await sha256(JSON.stringify(manifest));
  const existing = await batchSnapshot(payload.batchId, user.id);
  if (existing) {
    if (existing.batch.manifestHash !== manifestHash) return Response.json({ error: "Diese Batch-ID gehört bereits zu einer anderen bestätigten Prüfliste." }, { status: 409 });
    return Response.json({ ...existing, idempotent: true }, { status: 200 });
  }
  const checks = await duplicateChecks(manifest.map((item) => ({
    id: item.id,
    contentSha256: item.contentSha256,
    company: item.company,
    receiptDate: item.receiptDate,
    vendor: item.vendor,
    grossAmountCents: item.grossAmountCents,
  }))).catch(() => null);
  if (!checks) return Response.json({ error: "Die Dublettenprüfung ist momentan nicht erreichbar; der Batch wurde nicht angelegt." }, { status: 503 });
  const exact = checks.find((check) => check.duplicateKind === "exact");
  if (exact) return Response.json({ error: `Beleg ${exact.id} wurde inzwischen bereits gespeichert. Bitte Prüfliste aktualisieren.`, itemId: exact.id }, { status: 409 });
  const unacknowledged = checks.find((check) => check.duplicateKind === "possible_semantic" && !manifest.find((item) => item.id === check.id)?.acknowledgePossibleDuplicate);
  if (unacknowledged) return Response.json({ error: `Mögliche fachliche Dublette ${unacknowledged.id} muss ausdrücklich bestätigt werden.`, itemId: unacknowledged.id }, { status: 409 });

  const d1 = (env as typeof env & { DB?: D1Database }).DB;
  if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const now = new Date().toISOString();
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO receipt_bulk_upload_batches
        (id, manifest_hash, status, total_items, stored_items, failed_items, created_by, created_at, updated_at)
        VALUES (?, ?, 'ready', ?, 0, 0, ?, ?, ?)`)
        .bind(payload.batchId, manifestHash, manifest.length, user.id, now, now),
      ...manifest.map((item) => d1.prepare(`INSERT INTO receipt_bulk_upload_items
        (id, batch_id, position, idempotency_key, source_filename, canonical_filename, content_sha256,
         company, receipt_kind, payment_method, receipt_date, vendor, gross_amount_cents,
         canonical_source_type, source_filenames, canonical_page_count, scan_quality_status,
         status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'passed', 'ready', ?, ?)`)
        .bind(item.id, payload.batchId, item.position, item.idempotencyKey, item.sourceFilename.trim(), item.canonicalFilename.trim(), item.contentSha256,
          item.company, item.receiptKind, item.paymentMethod, item.receiptDate, item.vendor.trim(), item.grossAmountCents,
          item.canonicalSourceType, JSON.stringify(item.sourceFilenames), item.canonicalPageCount, now, now)),
    ]);
  } catch (error) {
    const recovered = await batchSnapshot(payload.batchId, user.id);
    if (recovered?.batch.manifestHash === manifestHash) return Response.json({ ...recovered, idempotent: true }, { status: 200 });
    console.error("Bulk receipt confirmation failed", error instanceof Error ? error.message : String(error));
    return Response.json({ error: "Der bestätigte Batch konnte nicht sicher reserviert werden; es wurde kein Beleg hochgeladen." }, { status: 409 });
  }
  const snapshot = await batchSnapshot(payload.batchId, user.id);
  return Response.json(snapshot, { status: 201 });
}
