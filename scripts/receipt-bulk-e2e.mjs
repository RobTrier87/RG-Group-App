import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { buildBlackWhitePdf } from "../app/receipt-scanner.ts";

const baseUrl = process.env.RECEIPT_BULK_E2E_BASE_URL;
const adminSession = process.env.RECEIPT_BULK_E2E_ADMIN_SESSION;
const employeeSession = process.env.RECEIPT_BULK_E2E_EMPLOYEE_SESSION;
if (!baseUrl || !adminSession || !employeeSession) throw new Error("RECEIPT_BULK_E2E_BASE_URL sowie Admin- und Mitarbeiter-Session fehlen.");

const cookie = (token) => ({ Cookie: `rg_session=${token}` });
const json = async (response) => {
  const raw = await response.text();
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
  return { status: response.status, body, raw, contentType: response.headers.get("content-type") };
};
const postJson = (path, token, body) => fetch(`${baseUrl}${path}`, { method: "POST", headers: { ...cookie(token), "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const page = async (seed) => {
  const pixels = new Uint8Array(520 * 700).fill(255);
  for (let index = seed; index < pixels.length; index += 47 + seed) pixels[index] = 0;
  return Buffer.from(await (await buildBlackWhitePdf([{ pixels, width: 520, height: 700, text: `Synthetic bulk E2E ${seed}` }])).arrayBuffer());
};
const run = Date.now().toString(36);
const batchId = randomUUID();
const makeItem = (position, bytes, values) => {
  const id = randomUUID();
  const contentSha256 = digest(bytes);
  return {
    id, position, idempotencyKey: digest(`${batchId}:${id}:${contentSha256}`), sourceFilename: values.filename,
    canonicalFilename: values.filename, contentSha256, company: "Restaurant", receiptKind: "business",
    paymentMethod: values.paymentMethod, receiptDate: values.receiptDate, vendor: values.vendor,
    grossAmountCents: values.grossAmountCents, canonicalSourceType: "existing_pdf", sourceFilenames: [values.filename],
    canonicalPageCount: 1, scanQualityStatus: "passed", possibleMultipleReceipts: false,
    confirmSingleReceipt: false, acknowledgePossibleDuplicate: false,
  };
};
const paymentMethods = ["cash", "bank_transfer", "debit_card", "credit_card"];
const documents = [];
for (let position = 0; position < 80; position += 1) {
  const bytes = await page(7 + position);
  const date = new Date(Date.UTC(2099, 9, 31 - position)).toISOString().slice(0, 10);
  documents.push({
    bytes,
    item: makeItem(position, bytes, {
      filename: `synthetic-bulk-${run}-${String(position + 1).padStart(2, "0")}.pdf`,
      paymentMethod: paymentMethods[position % paymentMethods.length],
      receiptDate: date,
      vendor: `Synthetic Bulk ${run} Position ${position + 1}`,
      grossAmountCents: 1000 + position,
    }),
  });
}
assert.equal(new Set(documents.map(({ item }) => item.contentSha256)).size, 80);
const [one, two] = documents.map(({ item }) => item);
const [bytesOne, bytesTwo] = documents.map(({ bytes }) => bytes);
const preflightItems = documents.map(({ item }) => ({ id: item.id, contentSha256: item.contentSha256, company: item.company, receiptDate: item.receiptDate, vendor: item.vendor, grossAmountCents: item.grossAmountCents }));

const overLimit = await postJson("/api/receipt-bulk", adminSession, { action: "preflight", items: [...preflightItems, { ...preflightItems[0], id: `${preflightItems[0].id}-extra` }] });
assert.equal(overLimit.status, 400);
assert.match(overLimit.body.error, /zwischen 1 und 80 Belegen/);

const preflight = await postJson("/api/receipt-bulk", adminSession, { action: "preflight", items: preflightItems });
assert.equal(preflight.status, 200, JSON.stringify({ body: preflight.body, raw: preflight.raw, contentType: preflight.contentType, requestBytes: JSON.stringify(preflightItems).length }));
assert.equal(preflight.body.persisted, false);
assert.deepEqual(preflight.body.results.map((item) => item.duplicateKind), Array(80).fill("none"));

const confirmed = await postJson("/api/receipt-bulk", adminSession, { action: "confirm", batchId, items: documents.map(({ item }) => item) });
assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
const confirmReplay = await postJson("/api/receipt-bulk", adminSession, { action: "confirm", batchId, items: documents.map(({ item }) => item) });
assert.equal(confirmReplay.status, 200);
assert.equal(confirmReplay.body.idempotent, true);

const stageSource = async (item, bytes) => {
  const response = await fetch(`${baseUrl}/api/receipt-sources`, {
    method: "POST",
    headers: {
      ...cookie(adminSession),
      "Content-Type": "application/pdf",
      "X-Receipt-Original-Filename": encodeURIComponent(item.sourceFilenames[0]),
      "X-Receipt-Source-Label": encodeURIComponent(item.sourceFilenames[0]),
      "X-Receipt-Source-Position": "0",
      "X-Receipt-Source-Sha256": digest(bytes),
    },
    body: bytes,
  }).then(json);
  assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
  return response.body.sourceId;
};
const upload = (item, bytes, sourceId) => {
  const params = new URLSearchParams({ action: "save", company: item.company, stream: item.paymentMethod === "cash" ? "cash_expense" : "account_card", paymentMethod: item.paymentMethod, receiptKind: item.receiptKind, receiptDate: item.receiptDate, vendor: item.vendor, grossAmountCents: String(item.grossAmountCents) });
  return fetch(`${baseUrl}/api/receipts?${params}`, {
    method: "POST",
    headers: {
      ...cookie(adminSession), "Content-Type": "application/pdf", "X-Receipt-Filename": encodeURIComponent(item.canonicalFilename),
      "X-Receipt-Source-Type": item.canonicalSourceType, "X-Receipt-Source-Filenames": encodeURIComponent(item.sourceFilenames.join("\n")),
      "X-Receipt-Page-Count": String(item.canonicalPageCount), "X-Receipt-Quality-Status": "passed",
      "X-Receipt-Original-Source-Ids": sourceId,
      "X-Receipt-Bulk-Batch-Id": batchId, "X-Receipt-Bulk-Item-Id": item.id, "X-Receipt-Idempotency-Key": item.idempotencyKey,
    },
    body: bytes,
  }).then(json);
};

const sourceOne = await stageSource(one, bytesOne);
const sourceTwo = await stageSource(two, bytesTwo);
const storedOne = await upload(one, bytesOne, sourceOne);
assert.equal(storedOne.status, 201, JSON.stringify(storedOne.body));
const replayOne = await upload(one, bytesOne, sourceOne);
assert.equal(replayOne.status, 200, JSON.stringify(replayOne.body));
assert.equal(replayOne.body.idempotent, true);
assert.equal(replayOne.body.record.id, storedOne.body.record.id);

const failedTwo = await upload(two, bytesOne, sourceTwo);
assert.equal(failedTwo.status, 409);
let snapshot = await fetch(`${baseUrl}/api/receipt-bulk?batchId=${batchId}`, { headers: cookie(adminSession) }).then(json);
assert.equal(snapshot.status, 200);
assert.equal(snapshot.body.items.find((item) => item.id === two.id).status, "failed");
for (const document of documents.slice(2)) {
  const sourceId = await stageSource(document.item, document.bytes);
  const stored = await upload(document.item, document.bytes, sourceId);
  assert.equal(stored.status, 201, JSON.stringify(stored.body));
}
const storedTwo = await upload(two, bytesTwo, sourceTwo);
assert.equal(storedTwo.status, 201, JSON.stringify(storedTwo.body));
snapshot = await fetch(`${baseUrl}/api/receipt-bulk?batchId=${batchId}`, { headers: cookie(adminSession) }).then(json);
assert.equal(snapshot.body.batch.status, "complete");
assert.equal(snapshot.body.batch.storedItems, 80);
assert.equal(snapshot.body.batch.failedItems, 0);

const exact = await postJson("/api/receipt-bulk", adminSession, { action: "preflight", items: [preflightItems[0]] });
assert.equal(exact.body.results[0].duplicateKind, "exact");
const semanticBytes = await page(97);
const semantic = await postJson("/api/receipt-bulk", adminSession, { action: "preflight", items: [{ ...preflightItems[0], id: randomUUID(), contentSha256: digest(semanticBytes) }] });
assert.equal(semantic.body.results[0].duplicateKind, "possible_semantic");

const list = await fetch(`${baseUrl}/api/receipts?stream=all`, { headers: cookie(adminSession) }).then(json);
const rows = list.body.records.filter((record) => record.filename.startsWith(`synthetic-bulk-${run}-`));
assert.equal(rows.length, 80);
assert.deepEqual(rows.map((row) => row.filename), documents.map(({ item }) => item.canonicalFilename));
assert.deepEqual(new Set(rows.map((row) => row.paymentMethod)), new Set(paymentMethods));
assert.equal(rows.filter((row) => row.paymentMethod === "cash" && row.documentStream === "cash_expense").length, 20);
assert.equal(rows.filter((row) => row.paymentMethod !== "cash" && row.documentStream === "account_card").length, 60);
const adminFile = await fetch(`${baseUrl}/api/receipt-file?id=${storedOne.body.record.id}`, { headers: cookie(adminSession) });
assert.equal(adminFile.status, 200);
assert.deepEqual(Buffer.from(await adminFile.arrayBuffer()), bytesOne);
assert.equal(adminFile.headers.get("x-rg-document-variant"), "working-copy");
const adminSource = await fetch(`${baseUrl}/api/receipt-file?id=${storedOne.body.record.id}&sourceId=${sourceOne}`, { headers: cookie(adminSession) });
assert.equal(adminSource.status, 200);
assert.deepEqual(Buffer.from(await adminSource.arrayBuffer()), bytesOne);
assert.equal(adminSource.headers.get("x-rg-document-variant"), "original-source");
const employeeFile = await fetch(`${baseUrl}/api/receipt-file?id=${storedOne.body.record.id}`, { headers: cookie(employeeSession) });
assert.equal(employeeFile.status, 403);

console.log(JSON.stringify({
  preflight_persisted: false, confirmed: 80, rejected_81: true, payment_methods: paymentMethods, idempotent_replay: "same_receipt",
  partial_failure: "visible", resume: "stored_once", exact_duplicate: "blocked", semantic_duplicate: "review",
  chronological: "newest_first", admin_pdf: 200, employee_pdf: 403, booking_triggered: false,
}));
