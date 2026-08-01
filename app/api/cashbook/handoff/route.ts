import { env } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { canonicalJson, sha256Hex, signTaskEnvelope } from "../../../../db/cashbook-bot";
import { getDb } from "../../../../db";
import { cashbookHandoffBatches, cashbookHandoffItems, cashbookQueue, receiptUploads } from "../../../../db/schema";

type RuntimeEnv = typeof env & { INTEGRATION_ENCRYPTION_KEY?: string; DB?: D1Database };
type D1Statement = ReturnType<D1Database["prepare"]>;
type HandoffRequest = { action?: unknown; receiptUploadIds?: unknown; clientRequestId?: unknown; batchId?: unknown; traceId?: unknown; stage?: unknown; clientVersion?: unknown };

const readyStatuses = new Set(["ready", "ready_for_dry_run"]);
const clientVersion = "rg-handoff-2026-08-01-r4";
const clientTraceStages = new Set(["click_intent", "blocked_busy", "blocked_selection", "dialog_cancelled", "fetch_start", "fetch_failed"]);
const validTraceId = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(value) ? value : "";

async function recordRequestAudit(d1: D1Database, traceId: string, stage: string, actorUserId: number, httpStatus: number | null, sourceVersion: string) {
  await d1.prepare(`INSERT OR IGNORE INTO cashbook_handoff_request_audit
    (trace_id, stage, http_status, actor_user_id, client_version, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).bind(traceId, stage, httpStatus, actorUserId, sourceVersion, new Date().toISOString()).run();
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen das Übergabeprotokoll sehen." }, { status: 403 });
  const d1 = (env as RuntimeEnv).DB;
  if (!d1) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const rows = await d1.prepare(`SELECT trace_id, stage, http_status, client_version, created_at
    FROM cashbook_handoff_request_audit ORDER BY id DESC LIMIT 30`).all();
  return Response.json({ clientVersion, audit: rows.results ?? [] });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen enforePOS-Aufträge erstellen oder abbrechen." }, { status: 403 });
  const runtime = env as RuntimeEnv;
  if (!runtime.DB || !runtime.INTEGRATION_ENCRYPTION_KEY) return Response.json({ error: "Der signierte HTTPS-Auftragskanal ist serverseitig nicht verfügbar." }, { status: 503 });
  const d1 = runtime.DB;
  const payload = await request.json().catch(() => ({})) as HandoffRequest;
  const db = getDb();

  if (payload.action === "trace_intent") {
    const traceId = validTraceId(payload.traceId);
    const stage = typeof payload.stage === "string" && clientTraceStages.has(payload.stage) ? payload.stage : "";
    if (!traceId || !stage) return Response.json({ error: "Ungültige Übergabediagnose." }, { status: 400 });
    await recordRequestAudit(d1, traceId, stage, user.id, 202, clientVersion);
    return Response.json({ ok: true, stage, clientVersion }, { status: 202 });
  }

  if (payload.action === "cancel_batch") {
    const batchId = typeof payload.batchId === "string" ? payload.batchId : "";
    const [batch] = await db.select().from(cashbookHandoffBatches).where(eq(cashbookHandoffBatches.id, batchId)).limit(1);
    if (!batch) return Response.json({ error: "Der Auftrag wurde nicht gefunden." }, { status: 404 });
    if (batch.status === "completed") return Response.json({ error: "Ein bestätigter Auftrag ist unveränderlich." }, { status: 409 });
    if (!["prepared", "in_progress"].includes(batch.status)) return Response.json({ error: "Dieser Auftrag ist bereits abgeschlossen." }, { status: 409 });
    const items = await db.select().from(cashbookHandoffItems).where(eq(cashbookHandoffItems.batchId, batchId));
    const now = new Date().toISOString();
    const statements: D1Statement[] = [];
    if (batch.status === "prepared") {
      statements.push(d1.prepare("UPDATE cashbook_handoff_batches SET status = 'cancelled', cancelled_at = ?, completed_at = ? WHERE id = ? AND status = 'prepared'").bind(now, now, batchId));
      for (const item of items.filter((row) => row.status === "prepared")) {
        statements.push(
          d1.prepare("UPDATE cashbook_handoff_items SET status = 'cancelled', result_message = 'admin_cancelled_before_claim', completed_at = ? WHERE id = ? AND status = 'prepared'").bind(now, item.id),
          d1.prepare(`INSERT INTO cashbook_audit_events
            (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, actor_user_id, created_at)
            VALUES (?, ?, ?, 'device_task_cancelled', 'cancelled_before_claim', ?, ?)`)
            .bind(item.cashbookQueueId, item.receiptUploadId, batchId, user.id, now),
        );
      }
      await d1.batch(statements);
      return Response.json({ ok: true, status: "cancelled", booked: false });
    }

    statements.push(d1.prepare("UPDATE cashbook_handoff_batches SET status = 'error_review', cancelled_at = ?, completed_at = ? WHERE id = ? AND status = 'in_progress'").bind(now, now, batchId));
    for (const item of items.filter((row) => row.status === "in_progress")) {
      statements.push(
        d1.prepare("UPDATE cashbook_handoff_items SET status = 'error_review', result_message = 'admin_cancelled_after_claim', completed_at = ? WHERE id = ? AND status = 'in_progress'").bind(now, item.id),
        d1.prepare("UPDATE cashbook_queue SET status = 'error_review', claimed_at = NULL, last_error = 'admin_cancelled_after_claim', updated_at = ? WHERE id = ? AND status = 'in_progress'").bind(now, item.cashbookQueueId),
        d1.prepare("UPDATE receipt_uploads SET cashbook_status = 'error_review' WHERE id = ? AND cashbook_status = 'in_progress'").bind(item.receiptUploadId),
        d1.prepare(`INSERT INTO cashbook_audit_events
          (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, actor_user_id, created_at)
          VALUES (?, ?, ?, 'device_task_needs_review', 'cancelled_after_claim', ?, ?)`)
          .bind(item.cashbookQueueId, item.receiptUploadId, batchId, user.id, now),
      );
    }
    await d1.batch(statements);
    return Response.json({ ok: true, status: "needs_review", booked: false });
  }

  if (payload.action !== "prepare_handoff") return Response.json({ error: "Ungültige Auftragsaktion." }, { status: 400 });
  const clientRequestId = validTraceId(payload.clientRequestId);
  const traceId = validTraceId(payload.traceId) || clientRequestId;
  const sourceVersion = typeof payload.clientVersion === "string" && /^[a-zA-Z0-9-]{3,80}$/.test(payload.clientVersion) ? payload.clientVersion : "legacy-client";
  const receiptUploadIds = Array.isArray(payload.receiptUploadIds)
    ? [...new Set(payload.receiptUploadIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!clientRequestId || !traceId) return Response.json({ error: "Die sichere Anforderungs-ID fehlt. Bitte die App vollständig neu laden." }, { status: 400 });
  await recordRequestAudit(d1, traceId, "request_received", user.id, null, sourceVersion);
  if (!receiptUploadIds.length || receiptUploadIds.length > 100) return Response.json({ error: "Bitte mindestens einen vollständigen Barbeleg auswählen." }, { status: 400 });
  const [existingRequest] = await db.select().from(cashbookHandoffBatches).where(eq(cashbookHandoffBatches.clientRequestId, clientRequestId)).limit(1);
  if (existingRequest) {
    const existingItems = await db.select({ receiptUploadId: cashbookHandoffItems.receiptUploadId })
      .from(cashbookHandoffItems).where(eq(cashbookHandoffItems.batchId, existingRequest.id));
    const existingReceiptIds = existingItems.map((item) => item.receiptUploadId).sort((a, b) => a - b);
    const requestedReceiptIds = [...receiptUploadIds].sort((a, b) => a - b);
    const sameSelection = existingReceiptIds.length === requestedReceiptIds.length
      && existingReceiptIds.every((id, index) => id === requestedReceiptIds[index]);
    const stillReady = existingRequest.status === "prepared" && Date.parse(existingRequest.expiresAt) > Date.now();
    if (sameSelection && stillReady) {
      const activeDevices = await d1.prepare("SELECT COUNT(*) AS count FROM cashbook_bot_devices WHERE status = 'active'").first() as { count?: number } | null;
      await recordRequestAudit(d1, traceId, "request_replayed", user.id, 200, sourceVersion);
      return Response.json({
        ok: true,
        booked: false,
        idempotent: true,
        status: "ready",
        batchId: existingRequest.id,
        itemCount: existingRequest.itemCount,
        totalAmountCents: existingRequest.totalAmountCents,
        expiresAt: existingRequest.expiresAt,
        availableDeviceCount: Number(activeDevices?.count ?? 0),
        clientVersion,
      }, { status: 200, headers: { "X-RG-Handoff-Version": clientVersion } });
    }
    return Response.json({ error: `Diese Anforderung existiert bereits als Auftrag ${existingRequest.id}, passt aber nicht mehr unverändert zur bestätigten Auswahl.`, batchId: existingRequest.id }, { status: 409 });
  }

  const rows = await db.select({
    queueId: cashbookQueue.id,
    receiptUploadId: cashbookQueue.receiptUploadId,
    company: cashbookQueue.company,
    queueStatus: cashbookQueue.status,
    receiptDate: cashbookQueue.receiptDate,
    vendor: cashbookQueue.vendor,
    purpose: cashbookQueue.purpose,
    amountCents: cashbookQueue.amountCents,
    currency: cashbookQueue.currency,
    claimedAt: cashbookQueue.claimedAt,
    extractionStatus: receiptUploads.extractionStatus,
    receiptCashbookStatus: receiptUploads.cashbookStatus,
    documentStream: receiptUploads.documentStream,
    paymentMethod: receiptUploads.paymentMethod,
  }).from(cashbookQueue).innerJoin(receiptUploads, eq(cashbookQueue.receiptUploadId, receiptUploads.id))
    .where(and(inArray(cashbookQueue.receiptUploadId, receiptUploadIds), eq(receiptUploads.receiptKind, "business"), eq(receiptUploads.paymentMethod, "cash"), eq(receiptUploads.documentStream, "cash_expense")));
  if (rows.length !== receiptUploadIds.length) return Response.json({ error: "Mindestens ein ausgewählter Beleg ist nicht mehr in der offenen Barkassenliste." }, { status: 409 });
  if (rows.some((row) => !readyStatuses.has(row.queueStatus) || !readyStatuses.has(row.receiptCashbookStatus ?? "") || row.claimedAt || row.extractionStatus !== "complete" || !row.receiptDate || !(row.vendor ?? row.purpose)?.trim() || row.amountCents === null || row.amountCents <= 0 || row.currency !== "EUR")) {
    return Response.json({ error: "Mindestens ein Beleg ist unvollständig, gesperrt oder bereits in Übergabe. Es wurde kein Auftrag erstellt." }, { status: 409 });
  }
  if (new Set(rows.map((row) => row.company)).size !== 1) return Response.json({ error: "Ein Auftrag darf nur Belege eines Unternehmens enthalten." }, { status: 409 });
  const previousItems = await db.select().from(cashbookHandoffItems).where(inArray(cashbookHandoffItems.receiptUploadId, receiptUploadIds));
  if (previousItems.some((item) => ["prepared", "in_progress", "booked"].includes(item.status))) return Response.json({ error: "Mindestens ein Beleg gehört bereits zu einem offenen oder bestätigten Auftrag." }, { status: 409 });

  const activeDevices = await d1.prepare("SELECT COUNT(*) AS count FROM cashbook_bot_devices WHERE status = 'active'").first() as { count?: number } | null;
  const availableDeviceCount = Number(activeDevices?.count ?? 0);
  if (availableDeviceCount < 1) {
    return Response.json({ error: "Noch kein aktiver enforePOS-Assistent gekoppelt. Bitte zuerst ein Buchungsgerät koppeln; es wurde kein Auftrag erstellt." }, { status: 409 });
  }

  const fingerprints = await Promise.all(rows.map((row) => sha256Hex(canonicalJson({ receiptId: row.receiptUploadId, date: row.receiptDate, amountCents: row.amountCents, supplier: (row.vendor ?? row.purpose)!.trim().toLocaleLowerCase("de-DE") }))));
  if (new Set(fingerprints).size !== fingerprints.length) return Response.json({ error: "Die Auswahl enthält inhaltlich doppelte Belege. Bitte einzeln prüfen." }, { status: 409 });

  const batchId = crypto.randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  const tasksForSignature = rows.map((row, index) => ({ receiptId: row.receiptUploadId, fingerprint: fingerprints[index], version: 1 }));
  const packageSignature = await signTaskEnvelope({ batchId, clientRequestId, expiresAt, tasks: tasksForSignature }, runtime.INTEGRATION_ENCRYPTION_KEY);
  const nonceHash = await sha256Hex(`https-pull-v1:${batchId}:${clientRequestId}`);
  const totalAmountCents = rows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0);
  const statements: D1Statement[] = [
    d1.prepare(`INSERT INTO cashbook_handoff_batches
      (id, client_request_id, nonce_hash, package_signature, status, item_count, total_amount_cents, currency, created_by, created_at, expires_at, version)
      VALUES (?, ?, ?, ?, 'prepared', ?, ?, 'EUR', ?, ?, ?, 1)`)
      .bind(batchId, clientRequestId, nonceHash, packageSignature, rows.length, totalAmountCents, user.id, createdAt, expiresAt),
    d1.prepare(`INSERT OR IGNORE INTO cashbook_handoff_request_audit
      (trace_id, stage, http_status, actor_user_id, client_version, created_at)
      VALUES (?, 'task_created', 201, ?, ?, ?)`).bind(traceId, user.id, sourceVersion, createdAt),
  ];
  rows.forEach((row, index) => {
    const idempotencyKey = `rg-cashbook-v2-${row.receiptUploadId}-${fingerprints[index].slice(0, 20)}`;
    statements.push(
      d1.prepare(`INSERT INTO cashbook_handoff_items
        (batch_id, cashbook_queue_id, receipt_upload_id, idempotency_key, receipt_fingerprint, version, status, result_message, started_at)
        VALUES (?, ?, ?, ?, ?, 1, 'prepared', 'awaiting_device_pull', ?)`)
        .bind(batchId, row.queueId, row.receiptUploadId, idempotencyKey, fingerprints[index], createdAt),
      d1.prepare(`INSERT INTO cashbook_audit_events
        (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, actor_user_id, created_at)
        VALUES (?, ?, ?, 'device_task_created', 'https_pull_ready_no_booking', ?, ?)`)
        .bind(row.queueId, row.receiptUploadId, batchId, user.id, createdAt),
    );
  });
  try {
    await d1.batch(statements);
  } catch {
    await recordRequestAudit(d1, traceId, "task_rejected", user.id, 409, sourceVersion);
    return Response.json({ error: "Die Auswahl wurde parallel verändert. Kein Belegstatus wurde geändert." }, { status: 409 });
  }
  return Response.json({ ok: true, booked: false, status: "ready", batchId, itemCount: rows.length, totalAmountCents, expiresAt, availableDeviceCount, clientVersion }, { status: 201, headers: { "X-RG-Handoff-Version": clientVersion } });
}
