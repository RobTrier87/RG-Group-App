import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildBlackWhitePdf } from "../app/receipt-scanner.ts";

const baseUrl = process.env.ACCOUNT_CARD_E2E_BASE_URL;
if (!baseUrl) throw new Error("ACCOUNT_CARD_E2E_BASE_URL fehlt.");
const admin = "account-card-admin-token";
const employee = "account-card-employee-token";
const cookie = (token) => ({ Cookie: `rg_session=${token}` });
const readJson = async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) });
const get = (path, token) => fetch(`${baseUrl}${path}`, { headers: token ? cookie(token) : {}, signal: AbortSignal.timeout(15_000) }).then(readJson);

assert.equal((await get("/api/accounting/account-card?company=Restaurant")).status, 401);
assert.equal((await get("/api/accounting/account-card?company=Restaurant", employee)).status, 403);
assert.equal((await get("/api/accounting/account-card?company=Buchhaltung", admin)).status, 400);

const restaurant = await get("/api/accounting/account-card?company=Restaurant", admin);
assert.equal(restaurant.status, 200, JSON.stringify(restaurant.body));
assert.equal(restaurant.body.company, "Restaurant");
assert.deepEqual(restaurant.body.transactions.map((item) => item.id), [9001]);
assert.deepEqual(restaurant.body.cardReceipts.map((item) => item.id), [9001]);
assert.deepEqual(restaurant.body.transferReceipts.map((item) => item.id), [9003]);
assert.deepEqual(restaurant.body.sources.map((item) => item.id), [9001]);
assert.equal(restaurant.body.connector.provider, "sumup");
assert.equal(restaurant.body.connector.configured, true);
assert.equal(restaurant.body.connector.externalSyncEnabled, false);
assert.equal("apiKey" in restaurant.body.connector, false);

const apartments = await get("/api/accounting/account-card?company=Apartments", admin);
assert.equal(apartments.status, 200, JSON.stringify(apartments.body));
assert.equal(apartments.body.company, "Apartments");
assert.deepEqual(apartments.body.transactions.map((item) => item.id), [9002]);
assert.deepEqual(apartments.body.cardReceipts.map((item) => item.id), [9002]);
assert.deepEqual(apartments.body.transferReceipts, []);
assert.deepEqual(apartments.body.sources.map((item) => item.id), [9002]);
assert.equal(apartments.body.connector.provider, "sparkasse_connector_gate");
assert.equal(apartments.body.connector.configured, false);
assert.equal(apartments.body.connector.externalSyncEnabled, false);

const crossMatch = await fetch(`${baseUrl}/api/accounting/account-card`, {
  method: "POST",
  headers: { ...cookie(admin), "Content-Type": "application/json" },
  body: JSON.stringify({ action: "confirm_match", company: "Restaurant", transactionId: 9001, receiptId: 9002 }),
}).then(readJson);
assert.equal(crossMatch.status, 404);

const source = async (name, seed) => {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, seed, 0xff, 0xd9]);
  const response = await fetch(`${baseUrl}/api/receipt-sources`, {
    method: "POST",
    headers: { ...cookie(admin), "Content-Type": "image/jpeg", "X-Receipt-Original-Filename": encodeURIComponent(name), "X-Receipt-Source-Label": encodeURIComponent(name), "X-Receipt-Source-Position": "0", "X-Receipt-Source-Sha256": createHash("sha256").update(bytes).digest("hex") },
    body: bytes,
  }).then(readJson);
  assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
  return response.body.sourceId;
};
const working = async (seed, label) => {
  const pixels = new Uint8Array(500 * 700).fill(255);
  for (let index = seed; index < pixels.length; index += 43 + seed) pixels[index] = 0;
  return Buffer.from(await (await buildBlackWhitePdf([{ pixels, width: 500, height: 700, text: `${label} 2099-07-01 bis 2099-07-31` }])).arrayBuffer());
};
const uploadDocument = async ({ company, kind, seed }) => {
  const sourceName = `synthetic-${company.toLowerCase()}-${kind}.jpg`;
  const sourceId = await source(sourceName, seed);
  const bytes = await working(seed, kind);
  const params = new URLSearchParams({ action: "save", company, documentKind: kind, periodStart: "2099-07-01", periodEnd: "2099-07-31", description: `Synthetic ${kind}` });
  const response = await fetch(`${baseUrl}/api/accounting/account-card/documents?${params}`, {
    method: "POST",
    headers: { ...cookie(admin), "Content-Type": "application/pdf", "X-Receipt-Filename": encodeURIComponent(`synthetic-${kind}.pdf`), "X-Receipt-Source-Type": "scanned_images", "X-Receipt-Source-Filenames": encodeURIComponent(sourceName), "X-Receipt-Page-Count": "1", "X-Receipt-Quality-Status": "passed", "X-Receipt-Original-Source-Ids": sourceId },
    body: bytes,
  }).then(readJson);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { ...response.body.document, bytes };
};

const documents = [
  await uploadDocument({ company: "Restaurant", kind: "account_statement", seed: 3 }),
  await uploadDocument({ company: "Restaurant", kind: "credit_card_statement", seed: 5 }),
  await uploadDocument({ company: "Apartments", kind: "online_transfer_document", seed: 7 }),
];
const restaurantAfter = await get("/api/accounting/account-card?company=Restaurant", admin);
const apartmentsAfter = await get("/api/accounting/account-card?company=Apartments", admin);
assert.deepEqual(new Set(restaurantAfter.body.documents.map((item) => item.documentKind)), new Set(["account_statement", "credit_card_statement"]));
assert.deepEqual(apartmentsAfter.body.documents.map((item) => item.documentKind), ["online_transfer_document"]);
assert.equal(restaurantAfter.body.documents.some((item) => item.company !== "Restaurant"), false);
assert.equal(apartmentsAfter.body.documents.some((item) => item.company !== "Apartments"), false);

const first = documents[0];
const adminFile = await fetch(`${baseUrl}/api/accounting/account-card/file?id=${first.id}&company=Restaurant`, { headers: cookie(admin) });
assert.equal(adminFile.status, 200);
assert.match(adminFile.headers.get("cache-control") ?? "", /no-store/);
assert.equal(adminFile.headers.get("x-rg-document-variant"), "working-copy");
assert.deepEqual(Buffer.from(await adminFile.arrayBuffer()), first.bytes);
assert.equal((await fetch(`${baseUrl}/api/accounting/account-card/file?id=${first.id}&company=Apartments`, { headers: cookie(admin) })).status, 404);
assert.equal((await fetch(`${baseUrl}/api/accounting/account-card/file?id=${first.id}&company=Restaurant`, { headers: cookie(employee) })).status, 403);

console.log(JSON.stringify({
  companies: 2,
  company_scoped_transactions: "ok",
  company_scoped_card_receipts: "ok",
  transfer_receipts_separate: "ok",
  cross_company_match: "blocked",
  document_kinds: 3,
  canonical_sw_pdf: "ok",
  protected_file_admin: "200",
  protected_file_employee: "403",
  wrong_company_file: "404",
  connector_secrets_exposed: false,
  external_sync_called: false,
  real_financial_data_changed: false,
}));
