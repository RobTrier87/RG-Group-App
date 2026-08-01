import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const baseUrl = process.env.CASHBOOK_E2E_BASE_URL;
const adminSession = process.env.CASHBOOK_E2E_ADMIN_SESSION;
const pollOnly = process.env.CASHBOOK_E2E_POLL_ONLY === "1";
const pollOnlyReceiptId = Number(process.env.CASHBOOK_E2E_RECEIPT_ID ?? 990001);
if (!baseUrl || !adminSession) throw new Error("CASHBOOK_E2E_BASE_URL und CASHBOOK_E2E_ADMIN_SESSION fehlen.");

const adminHeaders = { "Content-Type": "application/json", Cookie: `rg_session=${adminSession}` };
const json = async (response) => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.error ?? JSON.stringify(body)}`);
  return body;
};
const adminPost = (path, body) => fetch(`${baseUrl}${path}`, { method: "POST", headers: adminHeaders, body: JSON.stringify(body) }).then(json);
const devicePost = (token, body, allowConflict = false) => fetch(`${baseUrl}/api/cashbook/device/tasks`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
}).then(async (response) => {
  const value = await response.json().catch(() => ({}));
  if (!response.ok && !allowConflict) throw new Error(`HTTP ${response.status}: ${value.error ?? JSON.stringify(value)}`);
  return { status: response.status, value };
});
const canonicalJson = (value) => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
};
const sign = (value, key) => createHmac("sha256", key).update(canonicalJson(value)).digest("base64url");

const pairing = await adminPost("/api/cashbook/device/pairings", { action: "create_pairing" });
assert.match(pairing.pairingCode, /^[A-Z2-9]{8}$/);
const paired = await fetch(`${baseUrl}/api/cashbook/device/pair`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ pairing_code: pairing.pairingCode, device_name: "Synthetic Pull Bot" }),
}).then(json);
assert.ok(paired.device_token.length >= 30);
assert.ok(paired.task_signing_key.length >= 30);

const receiptUploadIds = pollOnly ? [pollOnlyReceiptId] : [990001, 990002, 990003];
const requestIds = [];
for (const receiptUploadId of receiptUploadIds) {
  const traceId = crypto.randomUUID();
  requestIds.push(traceId);
  const traced = await adminPost("/api/cashbook/handoff", { action: "trace_intent", traceId, stage: "click_intent", clientVersion: "rg-handoff-2026-08-01-r4" });
  assert.equal(traced.stage, "click_intent");
  const prepared = await adminPost("/api/cashbook/handoff", { action: "prepare_handoff", clientRequestId: traceId, traceId, clientVersion: "rg-handoff-2026-08-01-r4", receiptUploadIds: [receiptUploadId] });
  assert.equal(prepared.status, "ready");
  assert.equal(prepared.booked, false);
  assert.ok(prepared.availableDeviceCount >= 1);
  assert.equal(prepared.clientVersion, "rg-handoff-2026-08-01-r4");
  const replayed = await adminPost("/api/cashbook/handoff", { action: "prepare_handoff", clientRequestId: traceId, traceId, clientVersion: "rg-handoff-2026-08-01-r4", receiptUploadIds: [receiptUploadId] });
  assert.equal(replayed.batchId, prepared.batchId);
  assert.equal(replayed.status, "ready");
  assert.equal(replayed.booked, false);
  assert.equal(replayed.idempotent, true);
}

const polled = await devicePost(paired.device_token, { action: "poll_ready" });
assert.equal(polled.status, 200);
assert.equal(polled.value.transport, "https-pull-v1");
assert.equal(polled.value.tasks.length, receiptUploadIds.length);
const expectedKeys = ["amount_cents", "batch_id", "date", "fingerprint", "idempotency_key", "receipt_id", "supplier", "task_id", "version"];
for (const task of polled.value.tasks) {
  assert.deepEqual(Object.keys(task).sort(), expectedKeys);
  assert.equal(sign({ task, expires_at: polled.value.expires_at[task.task_id] }, paired.task_signing_key), polled.value.signatures[task.task_id]);
}

const requestAudit = await fetch(`${baseUrl}/api/cashbook/handoff`, { headers: { Cookie: `rg_session=${adminSession}` } }).then(json);
for (const requestId of requestIds) {
  const stages = requestAudit.audit.filter((row) => row.trace_id === requestId).map((row) => row.stage);
  assert.ok(stages.includes("click_intent"));
  assert.ok(stages.includes("request_received"));
  assert.ok(stages.includes("task_created"));
  assert.ok(stages.includes("request_replayed"));
}

if (pollOnly) {
  console.log(JSON.stringify({ pairing: "ok", click_audit: "ok", post_201_audit: "ok", idempotent_replay: "ok", prepared: 1, poll: 1, claim: 0, posted: 0, real_booking: false }));
  process.exit(0);
}

const byReceipt = new Map(polled.value.tasks.map((task) => [task.receipt_id, task]));
const posted = byReceipt.get("rg-receipt-990001");
const failed = byReceipt.get("rg-receipt-990002");
const timeout = byReceipt.get("rg-receipt-990003");
assert.ok(posted && failed && timeout);

const claim = async (task) => devicePost(paired.device_token, { action: "claim", task_id: task.task_id, version: task.version, idempotency_key: task.idempotency_key });
const result = async (task, status, externalReference = "") => devicePost(paired.device_token, { action: "result", task_id: task.task_id, version: task.version, idempotency_key: task.idempotency_key, status, external_reference: externalReference });

for (const task of [posted, failed, timeout]) {
  const claimed = await claim(task);
  assert.equal(claimed.status, 202);
  assert.equal(claimed.value.status, "in_progress");
  assert.equal(claimed.value.booked, false);
}

const postedResult = await result(posted, "posted", "SYNTHETIC-N4-SUCCESS");
assert.equal(postedResult.value.status, "posted");
assert.equal(postedResult.value.booked, true);
const postedReplay = await result(posted, "posted", "SYNTHETIC-N4-SUCCESS");
assert.equal(postedReplay.value.idempotent, true);
assert.equal(postedReplay.value.immutable, true);
const mutationAttempt = await devicePost(paired.device_token, { action: "result", task_id: posted.task_id, version: posted.version, idempotency_key: posted.idempotency_key, status: "posted", external_reference: "DIFFERENT" }, true);
assert.equal(mutationAttempt.status, 409);

for (const [task, state] of [[failed, "failed"], [timeout, "timeout"]]) {
  const response = await result(task, state);
  assert.equal(response.value.status, "needs_review");
  assert.equal(response.value.booked, false);
}

const empty = await devicePost(paired.device_token, { action: "poll_ready" });
assert.deepEqual(empty.value.tasks, []);
const unauthenticated = await fetch(`${baseUrl}/api/cashbook/device/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "poll_ready" }) });
assert.equal(unauthenticated.status, 401);

console.log(JSON.stringify({ pairing: "ok", poll: 3, claim: 3, posted: 1, needs_review: 2, immutable_replay: "ok", unauthorized: "blocked", real_booking: false }));
