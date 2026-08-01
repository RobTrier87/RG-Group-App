import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getDb } from ".";
import { hashToken } from "./security";
import { cashbookBotDevices } from "./schema";

type RuntimeEnv = typeof env & { DB?: D1Database; INTEGRATION_ENCRYPTION_KEY?: string };

export type CashbookBotDevice = typeof cashbookBotDevices.$inferSelect;

const encoder = new TextEncoder();

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function hmacBytes(value: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export async function sha256Hex(value: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function deriveTaskSigningKey(rootSecret: string, deviceId: string) {
  return bytesToBase64Url(await hmacBytes(`cashbook-device-signing:${deviceId}`, rootSecret));
}

export async function signTaskEnvelope(envelope: unknown, taskSigningKey: string) {
  return bytesToBase64Url(await hmacBytes(canonicalJson(envelope), taskSigningKey));
}

type LeasePayload = { taskId: string; deviceId: string; leaseId: string; version: number; expiresAt: string };

export async function createLeaseToken(payload: LeasePayload, rootSecret: string) {
  const encoded = bytesToBase64Url(encoder.encode(canonicalJson(payload)));
  const signature = bytesToBase64Url(await hmacBytes(encoded, rootSecret));
  return `${encoded}.${signature}`;
}

export async function verifyLeaseToken(token: string, expected: LeasePayload, rootSecret: string) {
  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra) return false;
  const expectedSignature = bytesToBase64Url(await hmacBytes(encoded, rootSecret));
  if (signature.length !== expectedSignature.length) return false;
  let mismatch = 0;
  for (let index = 0; index < signature.length; index += 1) mismatch |= signature.charCodeAt(index) ^ expectedSignature.charCodeAt(index);
  if (mismatch !== 0) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded))) as LeasePayload;
    return canonicalJson(parsed) === canonicalJson(expected);
  } catch {
    return false;
  }
}

export function createPairingCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

export function normalizePairingCode(value: unknown) {
  return typeof value === "string" ? value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) : "";
}

export async function authenticateCashbookBot(request: Request): Promise<CashbookBotDevice | null> {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (token.length < 30) return null;
  const db = getDb();
  const [device] = await db.select().from(cashbookBotDevices).where(eq(cashbookBotDevices.tokenHash, await hashToken(token))).limit(1);
  return device?.status === "active" ? device : null;
}

export function requireCashbookBotRuntime() {
  const runtime = env as RuntimeEnv;
  if (!runtime.DB || !runtime.INTEGRATION_ENCRYPTION_KEY) return null;
  return { d1: runtime.DB, rootSecret: runtime.INTEGRATION_ENCRYPTION_KEY };
}

export async function reapExpiredCashbookTasks(d1: D1Database) {
  const now = new Date().toISOString();
  const expiredItems = await d1.prepare(`SELECT hi.id, hi.batch_id, hi.cashbook_queue_id, hi.receipt_upload_id, hi.status
    FROM cashbook_handoff_items hi JOIN cashbook_handoff_batches hb ON hb.id = hi.batch_id
    WHERE (hi.status = 'prepared' AND hb.expires_at <= ?)
       OR (hi.status = 'in_progress' AND hi.lease_expires_at IS NOT NULL AND hi.lease_expires_at <= ?)
    LIMIT 100`).bind(now, now).all() as { results?: Array<{ id: number; batch_id: string; cashbook_queue_id: number; receipt_upload_id: number; status: string }> };
  const affectedBatches = new Set<string>();
  for (const item of expiredItems.results ?? []) {
    affectedBatches.add(item.batch_id);
    if (item.status === "prepared") {
      await d1.batch([
        d1.prepare("UPDATE cashbook_handoff_items SET status = 'cancelled', result_message = 'task_expired_before_claim', completed_at = ? WHERE id = ? AND status = 'prepared'").bind(now, item.id),
        d1.prepare(`INSERT INTO cashbook_audit_events
          (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, created_at)
          SELECT ?, ?, ?, 'device_task_expired', 'expired_before_claim', ?
          WHERE EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'cancelled')`)
          .bind(item.cashbook_queue_id, item.receipt_upload_id, item.batch_id, now, item.id),
      ]);
    } else {
      await d1.batch([
        d1.prepare("UPDATE cashbook_handoff_items SET status = 'error_review', result_message = 'lease_expired', completed_at = ? WHERE id = ? AND status = 'in_progress'").bind(now, item.id),
        d1.prepare(`UPDATE cashbook_queue SET status = 'error_review', claimed_at = NULL, last_error = 'lease_expired', updated_at = ?
          WHERE id = ? AND status = 'in_progress' AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review')`)
          .bind(now, item.cashbook_queue_id, item.id),
        d1.prepare(`UPDATE receipt_uploads SET cashbook_status = 'error_review'
          WHERE id = ? AND cashbook_status = 'in_progress' AND EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review')`)
          .bind(item.receipt_upload_id, item.id),
        d1.prepare(`INSERT INTO cashbook_audit_events
          (cashbook_queue_id, receipt_upload_id, batch_id, event_type, details, created_at)
          SELECT ?, ?, ?, 'lease_expired_review', 'lease_expired', ?
          WHERE EXISTS (SELECT 1 FROM cashbook_handoff_items WHERE id = ? AND status = 'error_review')`)
          .bind(item.cashbook_queue_id, item.receipt_upload_id, item.batch_id, now, item.id),
      ]);
    }
  }
  for (const batchId of affectedBatches) {
    const counts = await d1.prepare(`SELECT
      SUM(CASE WHEN status IN ('prepared', 'in_progress') THEN 1 ELSE 0 END) AS active_count,
      SUM(CASE WHEN status = 'booked' THEN 1 ELSE 0 END) AS posted_count,
      SUM(CASE WHEN status = 'error_review' THEN 1 ELSE 0 END) AS review_count,
      COUNT(*) AS item_count FROM cashbook_handoff_items WHERE batch_id = ?`).bind(batchId)
      .first() as { active_count: number; posted_count: number; review_count: number; item_count: number } | null;
    if (!counts?.item_count || counts.active_count) continue;
    const status = counts.posted_count === counts.item_count ? "completed" : counts.review_count ? "error_review" : "cancelled";
    await d1.prepare("UPDATE cashbook_handoff_batches SET status = ?, completed_at = ? WHERE id = ? AND status <> 'completed'").bind(status, now, batchId).run();
  }
}
