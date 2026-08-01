import { env } from "cloudflare:workers";
import { authenticateCashbookBot, createLeaseToken, deriveTaskSigningKey, reapExpiredCashbookTasks, requireCashbookBotRuntime, signTaskEnvelope } from "../../../../../db/cashbook-bot";

type RuntimeEnv = typeof env & { DB?: D1Database; INTEGRATION_ENCRYPTION_KEY?: string };
type D1Statement = ReturnType<D1Database["prepare"]>;
type TaskAction = {
  action?: unknown;
  task_id?: unknown;
  version?: unknown;
  idempotency_key?: unknown;
  status?: unknown;
  external_reference?: unknown;
};

type TaskRow = {
  item_id: number;
  batch_id: string;
  cashbook_queue_id: number;
  receipt_upload_id: number;
  idempotency_key: string;
  receipt_fingerprint: string | null;
  version: number;
  item_status: string;
  external_reference: string | null;
  claimed_by_device_id: string | null;
  lease_id: string | null;
  lease_expires_at: string | null;
  expires_at: string;
  receipt_date: string | null;
  amount_cents: number | null;
  supplier: string | null;
};

function itemIdFromTaskId(value: unknown) {
  if (typeof value !== "string") return null;
  const match = /^cashbook-task-(\d+)$/.exec(value);
  const id = match ? Number(match[1]) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

function taskVersion(value: unknown) {
  const version = Number(value);
  return Number.isInteger(version) && version >= 1 ? version : null;
}

async function loadTask(d1: D1Database, itemId: number) {
  return await d1.prepare(`SELECT hi.id AS item_id, hi.batch_id, hi.cashbook_queue_id, hi.receipt_upload_id,
      hi.idempotency_key, hi.receipt_fingerprint, hi.version, hi.status AS item_status,
      hi.external_reference, hi.claimed_by_device_id, hi.lease_id, hi.lease_expires_at,
      hb.expires_at, cq.receipt_date, cq.amount_cents,
      COALESCE(NULLIF(TRIM(cq.vendor), ''), NULLIF(TRIM(cq.purpose), '')) AS supplier
    FROM cashbook_handoff_items hi
    JOIN cashbook_handoff_batches hb ON hb.id = hi.batch_id
    JOIN cashbook_queue cq ON cq.id = hi.cashbook_queue_id
    WHERE hi.id = ?`).bind(itemId).first() as TaskRow | null;
}

async function refreshBatchStatus(d1: D1Database, batchId: string) {
  const counts = await d1.prepare(`SELECT
      SUM(CASE WHEN status = 'prepared' THEN 1 ELSE 0 END) AS prepared_count,
      SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS progress_count,
      SUM(CASE WHEN status = 'booked' THEN 1 ELSE 0 END) AS posted_count,
      SUM(CASE WHEN status = 'error_review' THEN 1 ELSE 0 END) AS review_count,
      COUNT(*) AS item_count
    FROM cashbook_handoff_items WHERE batch_id = ?`).bind(batchId).first() as { prepared_count: number; progress_count: number; posted_count: number; review_count: number; item_count: number } | null;
  if (!counts?.item_count) return;
  const status = counts.posted_count === counts.item_count
    ? "completed"
    : counts.prepared_count || counts.progress_count
      ? "in_progress"
      : counts.review_count
        ? "error_review"
        : "cancelled";
  const completedAt = ["completed", "error_review", "cancelled"].includes(status) ? new Date().toISOString() : null;
  await d1.prepare("UPDATE cashbook_handoff_batches SET status = ?, completed_at = ? WHERE id = ? AND status <> 'completed'")
    .bind(status, completedAt, batchId).run();
}

async function pollReady(d1: D1Database, rootSecret: string, deviceId: string) {
  const now = new Date().toISOString();
  const rows = await d1.prepare(`SELECT hi.id AS item_id, hi.batch_id, hi.cashbook_queue_id, hi.receipt_upload_id,
      hi.idempotency_key, hi.receipt_fingerprint, hi.version, hi.status AS item_status,
      hi.external_reference, hi.claimed_by_device_id, hi.lease_id, hi.lease_expires_at,
      hb.expires_at, cq.receipt_date, cq.amount_cents,
      COALESCE(NULLIF(TRIM(cq.vendor), ''), NULLIF(TRIM(cq.purpose), '')) AS supplier
    FROM cashbook_handoff_items hi
    JOIN cashbook_handoff_batches hb ON hb.id = hi.batch_id
    JOIN cashbook_queue cq ON cq.id = hi.cashbook_queue_id
    JOIN receipt_uploads ru ON ru.id = hi.receipt_upload_id
    WHERE hi.status = 'prepared' AND hb.status IN ('prepared', 'in_progress') AND hb.expires_at > ?
      AND cq.status IN ('ready', 'ready_for_dry_run') AND cq.claimed_at IS NULL
      AND ru.cashbook_status IN ('ready', 'ready_for_dry_run')
      AND ru.receipt_kind = 'business' AND ru.payment_method = 'cash' AND ru.document_stream = 'cash_expense'
      AND cq.receipt_date IS NOT NULL AND cq.amount_cents > 0
      AND COALESCE(NULLIF(TRIM(cq.vendor), ''), NULLIF(TRIM(cq.purpose), '')) IS NOT NULL
    ORDER BY hb.created_at ASC, hi.id ASC LIMIT 100`).bind(now).all() as { results?: TaskRow[] };
  const tasks = (rows.results ?? []).map((row) => ({
    task_id: `cashbook-task-${row.item_id}`,
    batch_id: row.batch_id,
    receipt_id: `rg-receipt-${row.receipt_upload_id}`,
    fingerprint: row.receipt_fingerprint ?? "",
    date: row.receipt_date!,
    amount_cents: row.amount_cents!,
    supplier: row.supplier!,
    version: row.version,
    idempotency_key: row.idempotency_key,
  }));
  const taskSigningKey = await deriveTaskSigningKey(rootSecret, deviceId);
  const signatures: Record<string, string> = {};
  const expires_at: Record<string, string> = {};
  for (const task of tasks) {
    expires_at[task.task_id] = rows.results?.find((row) => `cashbook-task-${row.item_id}` === task.task_id)?.expires_at ?? "";
    signatures[task.task_id] = await signTaskEnvelope({ task, expires_at: expires_at[task.task_id] }, taskSigningKey);
  }
  return Response.json({ tasks, signatures, expires_at, transport: "https-pull-v1" });
}

async function claimTask(d1: D1Database, rootSecret: string, deviceId: string, payload: TaskAction) {
  const itemId = itemIdFromTaskId(payload.task_id);
  const version = taskVersion(payload.version);
  const idempotencyKey = typeof payload.idempotency_key === "string" ? payload.idempotency_key : "";
  if (!itemId || !version || !idempotencyKey) return Response.json({ error: "Unvollständiger Claim." }, { status: 400 });
  const row = await loadTask(d1, itemId);
  if (!row || row.version !== version || row.idempotency_key !== idempotencyKey) return Response.json({ error: "Task-Version oder Idempotenzschlüssel ist ungültig." }, { status: 409 });
  const now = new Date();
  const nowIso = now.toISOString();
  if (row.item_status === "in_progress" && row.claimed_by_device_id === deviceId && row.lease_expires_at && row.lease_expires_at > nowIso && row.lease_id) {
    return Response.json({ status: "in_progress", task_id: `cashbook-task-${itemId}`, lease_expires_at: row.lease_expires_at, booked: false, idempotent: true }, { status: 202 });
  }
  if (row.item_status !== "prepared" || row.expires_at <= nowIso) return Response.json({ error: "Der Task ist nicht mehr claimbar." }, { status: 409 });

  const leaseId = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  const statements: D1Statement[] = [
    d1.prepare(`UPDATE cashbook_handoff_items SET
        status = 'in_progress', claimed_by_device_id = ?, lease_id = ?, lease_expires_at = ?,
        result_message = 'device_claimed', completed_at = NULL
      WHERE id = ? AND status = 'prepared' AND version = ? AND idempotency_key = ?
        AND EXISTS (SELECT 1 FROM cashbook_handoff_batches hb WHERE hb.id = cashbook_handoff_items.batch_id AND hb.expires_at > ?)
        AND EXISTS (SELECT 1 FROM cashbook_queue cq WHERE cq.id = cashbook_handoff_items.cashbook_queue_id
          AND cq.status IN ('ready', 'ready_for_dry_run') AND cq.claimed_at IS NULL)`)
      .bind(deviceId, leaseId, leaseExpiresAt, itemId, version, idempotencyKey, nowIso),
    d1.prepare(`UPDATE cashbook_handoff_batches SET status = 'in_progress', claimed_by_device_id = COALESCE(claimed_by_device_id, ?),
      claim_idempotency_key = COALESCE(claim_idempotency_key, ?), lease_id = COALESCE(lease_id, ?), lease_expires_at = ?
      WHERE id = ? AND status IN ('prepared', 'in_progress')
        AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND lease_id = ?)`)
      .bind(deviceId, idempotencyKey, leaseId, leaseExpiresAt, row.batch_id, itemId, deviceId, leaseId),
    d1.prepare(`UPDATE cashbook_queue SET status = 'in_progress', claimed_at = ?, last_error = NULL, updated_at = ?
      WHERE id = ? AND status IN ('ready', 'ready_for_dry_run') AND claimed_at IS NULL
        AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND lease_id = ?)`)
      .bind(nowIso, nowIso, row.cashbook_queue_id, itemId, deviceId, leaseId),
    d1.prepare(`UPDATE receipt_uploads SET cashbook_status = 'in_progress'
      WHERE id = ? AND cashbook_status IN ('ready', 'ready_for_dry_run')
        AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND lease_id = ?)`)
      .bind(row.receipt_upload_id, itemId, deviceId, leaseId),
    d1.prepare(`INSERT INTO cashbook_audit_events
      (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, created_at)
      SELECT ?, ?, ?, 'device_task_claimed', 'https_pull_claimed_no_booking', ?
      WHERE EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND lease_id = ?)`)
      .bind(row.cashbook_queue_id, row.receipt_upload_id, row.batch_id, nowIso, itemId, deviceId, leaseId),
  ];
  const results = await d1.batch(statements);
  if (!results[0].meta.changes || !results[2].meta.changes || !results[3].meta.changes) return Response.json({ error: "Der Task wurde parallel geclaimt oder ist nicht mehr bereit." }, { status: 409 });
  const leaseToken = await createLeaseToken({ taskId: `cashbook-task-${itemId}`, deviceId, leaseId, version, expiresAt: leaseExpiresAt }, rootSecret);
  return Response.json({ status: "in_progress", task_id: `cashbook-task-${itemId}`, lease_expires_at: leaseExpiresAt, lease_token: leaseToken, booked: false }, { status: 202 });
}

async function recordResult(d1: D1Database, deviceId: string, payload: TaskAction) {
  const itemId = itemIdFromTaskId(payload.task_id);
  const version = taskVersion(payload.version);
  const idempotencyKey = typeof payload.idempotency_key === "string" ? payload.idempotency_key : "";
  const status = typeof payload.status === "string" ? payload.status : "";
  const externalReference = typeof payload.external_reference === "string" ? payload.external_reference.trim().slice(0, 160) : "";
  if (!itemId || !version || !idempotencyKey || !["posted", "failed", "timeout"].includes(status)) return Response.json({ error: "Unvollständiges Task-Ergebnis." }, { status: 400 });
  if (status === "posted" && externalReference.length < 3) return Response.json({ error: "Ein sichtbarer N4-Erfolgsbeleg ist für posted zwingend." }, { status: 400 });

  const row = await loadTask(d1, itemId);
  if (!row || row.version !== version || row.idempotency_key !== idempotencyKey) return Response.json({ error: "Task-Version oder Idempotenzschlüssel ist ungültig." }, { status: 409 });
  if (row.item_status === "booked") {
    if (status === "posted" && row.external_reference === externalReference) return Response.json({ status: "posted", immutable: true, idempotent: true });
    return Response.json({ error: "Ein gebuchter Task ist unveränderlich." }, { status: 409 });
  }
  const now = new Date().toISOString();
  if (row.item_status !== "in_progress" || row.claimed_by_device_id !== deviceId || !row.lease_expires_at || row.lease_expires_at <= now) {
    return Response.json({ error: "Kein gültiger, diesem Gerät gehörender Lease. Der Task wird nicht gebucht." }, { status: 409 });
  }

  const statements: D1Statement[] = [];
  if (status === "posted") {
    statements.push(
      d1.prepare(`UPDATE cashbook_handoff_items SET status = 'booked', external_reference = ?, result_message = 'device_result_posted', completed_at = ?
        WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND version = ? AND idempotency_key = ? AND lease_expires_at > ?`)
        .bind(externalReference, now, itemId, deviceId, version, idempotencyKey, now),
      d1.prepare(`UPDATE cashbook_queue SET status = 'booked', external_reference = ?, posted_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ? AND status = 'in_progress'
          AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'booked' AND claimed_by_device_id = ? AND external_reference = ?)`)
        .bind(externalReference, now, now, row.cashbook_queue_id, itemId, deviceId, externalReference),
      d1.prepare(`UPDATE receipt_uploads SET cashbook_status = 'booked'
        WHERE id = ? AND cashbook_status = 'in_progress'
          AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'booked' AND claimed_by_device_id = ? AND external_reference = ?)`)
        .bind(row.receipt_upload_id, itemId, deviceId, externalReference),
      d1.prepare(`INSERT INTO cashbook_audit_events
        (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, created_at)
        SELECT ?, ?, ?, 'device_task_posted', 'verified_n4_success', ?
        WHERE EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'booked' AND claimed_by_device_id = ? AND external_reference = ?)`)
        .bind(row.cashbook_queue_id, row.receipt_upload_id, row.batch_id, now, itemId, deviceId, externalReference),
    );
  } else {
    statements.push(
      d1.prepare(`UPDATE cashbook_handoff_items SET status = 'error_review', result_message = ?, completed_at = ?
        WHERE id = ? AND status = 'in_progress' AND claimed_by_device_id = ? AND version = ? AND idempotency_key = ? AND lease_expires_at > ?`)
        .bind(`device_result_${status}`, now, itemId, deviceId, version, idempotencyKey, now),
      d1.prepare(`UPDATE cashbook_queue SET status = 'error_review', claimed_at = NULL, last_error = ?, updated_at = ?
        WHERE id = ? AND status = 'in_progress'
          AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review' AND claimed_by_device_id = ?)`)
        .bind(`device_result_${status}`, now, row.cashbook_queue_id, itemId, deviceId),
      d1.prepare(`UPDATE receipt_uploads SET cashbook_status = 'error_review'
        WHERE id = ? AND cashbook_status = 'in_progress'
          AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review' AND claimed_by_device_id = ?)`)
        .bind(row.receipt_upload_id, itemId, deviceId),
      d1.prepare(`INSERT INTO cashbook_audit_events
        (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, created_at)
        SELECT ?, ?, ?, 'device_task_needs_review', 'device_reported_non_success', ?
        WHERE EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review' AND claimed_by_device_id = ?)`)
        .bind(row.cashbook_queue_id, row.receipt_upload_id, row.batch_id, now, itemId, deviceId),
    );
  }
  const results = await d1.batch(statements);
  if (!results[0].meta.changes) return Response.json({ error: "Das Ergebnis wurde parallel verändert; keine Folgemutation wurde vorgenommen." }, { status: 409 });
  const updated = await loadTask(d1, itemId);
  if (status === "posted" && updated?.item_status !== "booked") return Response.json({ error: "Das posted-Ergebnis konnte nicht atomar bestätigt werden." }, { status: 409 });
  if (status !== "posted" && updated?.item_status !== "error_review") return Response.json({ error: "Das Fehlerergebnis konnte nicht atomar bestätigt werden." }, { status: 409 });
  await refreshBatchStatus(d1, row.batch_id);
  return Response.json({ status: status === "posted" ? "posted" : "needs_review", immutable: status === "posted", booked: status === "posted" });
}

export async function POST(request: Request) {
  const runtime = requireCashbookBotRuntime();
  if (!runtime) return Response.json({ error: "Der HTTPS-Gerätekanal ist serverseitig nicht verfügbar." }, { status: 503 });
  const device = await authenticateCashbookBot(request);
  if (!device) return Response.json({ error: "Geräte-Authentifizierung fehlgeschlagen." }, { status: 401 });
  await reapExpiredCashbookTasks(runtime.d1);
  const now = new Date().toISOString();
  await runtime.d1.prepare("UPDATE cashbook_bot_devices SET last_seen_at = ? WHERE id = ? AND status = 'active'").bind(now, device.id).run();
  const payload = await request.json().catch(() => ({})) as TaskAction;
  if (payload.action === "poll_ready") return pollReady(runtime.d1, runtime.rootSecret, device.id);
  if (payload.action === "claim") return claimTask(runtime.d1, runtime.rootSecret, device.id, payload);
  if (payload.action === "result") return recordResult(runtime.d1, device.id, payload);
  return Response.json({ error: "Ungültige Geräteaktion." }, { status: 400 });
}

export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
