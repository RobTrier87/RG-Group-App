import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildBlackWhitePdf } from "../app/receipt-scanner.ts";

const baseUrl = process.env.EMPLOYEE_RBAC_E2E_BASE_URL;
const adminSession = process.env.EMPLOYEE_RBAC_E2E_ADMIN_SESSION;
const restaurantSession = process.env.EMPLOYEE_RBAC_E2E_RESTAURANT_SESSION;
const apartmentsSession = process.env.EMPLOYEE_RBAC_E2E_APARTMENTS_SESSION;
if (!baseUrl || !adminSession || !restaurantSession || !apartmentsSession) {
  throw new Error("EMPLOYEE_RBAC_E2E_BASE_URL und die drei Session-Tokens fehlen.");
}

const cookie = (token) => ({ Cookie: `rg_session=${token}` });
const readJson = async (response) => ({ response, body: await response.json().catch(() => ({})) });
const requestJson = (path, token, init = {}) => fetch(`${baseUrl}${path}`, {
  ...init,
  signal: AbortSignal.timeout(15_000),
  headers: { ...cookie(token), Connection: "close", ...(init.headers ?? {}) },
}).then(readJson);

const users = [
  { token: restaurantSession, expectedCompany: "Restaurant", displayName: "Synthetic Restaurant User", manipulatedCompany: "Apartments" },
  { token: apartmentsSession, expectedCompany: "Apartments", displayName: "Synthetic Apartments User", manipulatedCompany: "Restaurant" },
];
const methods = ["cash", "debit_card", "credit_card"];
const run = Date.now().toString(36);
const receiptPrefix = `synthetic-rbac-${run}-`;
const canonicalPdf = async (seed) => {
  const pixels = new Uint8Array(520 * 700).fill(255);
  for (let index = seed; index < pixels.length; index += 41 + seed) pixels[index] = 0;
  return Buffer.from(await (await buildBlackWhitePdf([{ pixels, width: 520, height: 700, text: `Synthetic RBAC receipt ${run} ${seed}` }])).arrayBuffer());
};
const stageSource = async (token, sourceName, seed) => {
  const sourceBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, seed, 0xff, 0xd9]);
  const response = await requestJson("/api/receipt-sources", token, {
    method: "POST",
    headers: {
      "Content-Type": "image/jpeg",
      "X-Receipt-Original-Filename": encodeURIComponent(sourceName),
      "X-Receipt-Source-Label": encodeURIComponent(sourceName),
      "X-Receipt-Source-Position": "0",
      "X-Receipt-Source-Sha256": createHash("sha256").update(sourceBytes).digest("hex"),
    },
    body: sourceBytes,
  });
  assert.ok([200, 201].includes(response.response.status), JSON.stringify(response.body));
  return response.body.sourceId;
};
const canonicalHeaders = (filename, sourceName = filename, sourceId = "") => ({
  "Content-Type": "application/pdf",
  "X-Receipt-Filename": encodeURIComponent(filename),
  "X-Receipt-Source-Type": "scanned_images",
  "X-Receipt-Source-Filenames": encodeURIComponent(sourceName),
  "X-Receipt-Page-Count": "1",
  "X-Receipt-Quality-Status": "passed",
  ...(sourceId ? { "X-Receipt-Original-Source-Ids": sourceId } : {}),
});

for (const user of users) {
  const me = await requestJson("/api/auth/me", user.token);
  assert.equal(me.response.status, 200);
  assert.equal(me.body.user.businessUnit, user.expectedCompany);
  assert.notEqual(me.body.user.role, "admin");

  const list = await requestJson("/api/receipts?stream=all", user.token);
  assert.equal(list.response.status, 403);
  assert.equal("records" in list.body, false);

  const file = await requestJson("/api/receipt-file?id=1", user.token);
  assert.equal(file.response.status, 403);
}

const monthlyBaseline = await requestJson("/api/accounting/monthly-summary?month=2099-12", adminSession);
assert.equal(monthlyBaseline.response.status, 200);

const created = [];
let ordinal = 0;
for (const user of users) {
  for (const paymentMethod of methods) {
    ordinal += 1;
    const filename = `${receiptPrefix}${user.expectedCompany.toLowerCase()}-${paymentMethod}.pdf`;
    const amount = 1000 + ordinal;
    const sourceName = `${filename.replace(/\.pdf$/, "")}.jpg`;
    const sourceId = await stageSource(user.token, sourceName, ordinal);
    const params = new URLSearchParams({
      action: "save",
      company: user.manipulatedCompany,
      stream: "general",
      paymentMethod,
      receiptKind: "private",
      receiptDate: `2099-12-${String(ordinal).padStart(2, "0")}`,
      vendor: `Synthetic ${user.expectedCompany} ${paymentMethod}`,
      grossAmountCents: String(amount),
    });
    const uploaded = await requestJson(`/api/receipts?${params}`, user.token, {
      method: "POST",
      headers: canonicalHeaders(filename, sourceName, sourceId),
      body: await canonicalPdf(ordinal),
    });
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.body));
    assert.deepEqual(uploaded.body, { ok: true });
    created.push({ ...user, paymentMethod, filename, amount });
  }
}

const forbiddenBank = await requestJson(`/api/receipts?${new URLSearchParams({
  action: "save",
  company: "Apartments",
  stream: "account_card",
  paymentMethod: "bank_transfer",
  receiptKind: "business",
  receiptDate: "2099-12-20",
  vendor: "Synthetic forbidden bank",
  grossAmountCents: "2000",
})}`, restaurantSession, {
  method: "POST",
  headers: canonicalHeaders("synthetic-forbidden-bank.pdf"),
  body: await canonicalPdf(20),
});
assert.equal(forbiddenBank.response.status, 403);

const adminList = await requestJson("/api/receipts?stream=all", adminSession);
assert.equal(adminList.response.status, 200);
const records = adminList.body.records.filter((record) => record.filename.startsWith(receiptPrefix));
assert.equal(records.length, 6);
for (const expected of created) {
  const record = records.find((candidate) => candidate.filename === expected.filename);
  assert.ok(record);
  assert.equal(record.company, expected.expectedCompany, "client company must be ignored for employees");
  assert.equal(record.paymentMethod, expected.paymentMethod);
  assert.equal(record.receiptKind, "business", "client private kind must be ignored for employees");
  assert.equal(record.uploadedBy, expected.displayName);
}

const employeeFile = await fetch(`${baseUrl}/api/receipt-file?id=${records[0].id}`, { headers: cookie(restaurantSession) });
assert.equal(employeeFile.status, 403);
const adminFile = await fetch(`${baseUrl}/api/receipt-file?id=${records[0].id}`, { headers: cookie(adminSession) });
assert.equal(adminFile.status, 200);
assert.equal(adminFile.headers.get("content-type"), "application/pdf");

for (const method of ["PUT", "PATCH", "DELETE"]) {
  const body = method === "PUT" ? { id: records[0].id } : method === "PATCH" ? { id: records[0].id, receiptKind: "private" } : { id: records[0].id, filename: records[0].filename, grossAmountCents: records[0].grossAmountCents };
  let forbidden = await requestJson("/api/receipts", restaurantSession, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // Wrangler dev can briefly return an empty transport-level 503 while its
  // local isolate rotates. The request is employee-only and fail-closed, so a
  // bounded retry verifies the application-level denial without any write.
  for (let attempt = 0; forbidden.response.status === 503 && attempt < 2; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    forbidden = await requestJson("/api/receipts", restaurantSession, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  assert.equal(forbidden.response.status, 403, `${method}: ${JSON.stringify(forbidden.body)}`);
}

const cashbook = await requestJson("/api/cashbook?month=2099-12", adminSession);
assert.equal(cashbook.response.status, 200);
const syntheticCash = cashbook.body.cashExpenses.filter((row) => row.filename.startsWith(receiptPrefix));
assert.equal(syntheticCash.length, 2);
assert.deepEqual(new Set(syntheticCash.map((row) => row.uploadedBy)), new Set(users.map((user) => user.displayName)));

const accountCard = await requestJson("/api/accounting/account-card", adminSession);
assert.equal(accountCard.response.status, 200);
assert.equal(accountCard.body.receipts.filter((record) => record.filename.startsWith(receiptPrefix)).length, 4);

const monthlyBeforePrivate = await requestJson("/api/accounting/monthly-summary?month=2099-12", adminSession);
assert.equal(monthlyBeforePrivate.response.status, 200);
for (const user of users) {
  const expected = created.filter((row) => row.expectedCompany === user.expectedCompany).reduce((sum, row) => sum + row.amount, 0);
  assert.equal(monthlyBeforePrivate.body.businesses[user.expectedCompany].expenseCents, monthlyBaseline.body.businesses[user.expectedCompany].expenseCents + expected);
}

const privateParams = new URLSearchParams({
  action: "save",
  company: "Restaurant",
  stream: "general",
  paymentMethod: "cash",
  receiptKind: "private",
  receiptDate: "2099-12-21",
  vendor: "Synthetic private receipt",
  grossAmountCents: "7777",
});
const privateFilename = `synthetic-private-${run}.pdf`;
const privateSourceName = `synthetic-private-${run}.jpg`;
const privateSourceId = await stageSource(adminSession, privateSourceName, 21);
const privateUpload = await requestJson(`/api/receipts?${privateParams}`, adminSession, {
  method: "POST",
  headers: canonicalHeaders(privateFilename, privateSourceName, privateSourceId),
  body: await canonicalPdf(21),
});
assert.equal(privateUpload.response.status, 201, JSON.stringify(privateUpload.body));
assert.equal(privateUpload.body.record.receiptKind, "private");
assert.equal(privateUpload.body.record.documentStream, "general");

const monthlyAfterPrivate = await requestJson("/api/accounting/monthly-summary?month=2099-12", adminSession);
assert.deepEqual(monthlyAfterPrivate.body.businesses, monthlyBeforePrivate.body.businesses);
const cashbookAfterPrivate = await requestJson("/api/cashbook?month=2099-12", adminSession);
assert.equal(cashbookAfterPrivate.body.cashExpenses.filter((row) => row.filename === privateFilename).length, 0);
const accountAfterPrivate = await requestJson("/api/accounting/account-card", adminSession);
assert.equal(accountAfterPrivate.body.receipts.filter((row) => row.filename === privateFilename).length, 0);

console.log(JSON.stringify({
  employees: 2,
  payment_methods: 3,
  uploads: 6,
  company_tampering: "blocked",
  private_tampering: "forced_business",
  list_access: "blocked",
  file_access: "blocked",
  edit_delete_retry: "blocked",
  admin_file: "ok",
  cash_queue: 2,
  account_card: 4,
  private_aggregates: "excluded",
  real_financial_data_changed: false,
}));
