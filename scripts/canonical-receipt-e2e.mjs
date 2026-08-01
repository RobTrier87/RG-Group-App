import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { buildBlackWhitePdf } from "../app/receipt-scanner.ts";

const baseUrl = process.env.CANONICAL_PDF_E2E_BASE_URL;
const adminSession = process.env.CANONICAL_PDF_E2E_ADMIN_SESSION;
const employeeSession = process.env.CANONICAL_PDF_E2E_EMPLOYEE_SESSION;
if (!baseUrl || !adminSession || !employeeSession) throw new Error("Canonical-PDF-E2E-Konfiguration fehlt.");

const cookie = (token) => ({ Cookie: `rg_session=${token}` });
const sourceFilename = "synthetic-block3-original.pdf";
const workingFilename = "synthetic-block3-arbeitsfassung.pdf";
const query = new URLSearchParams({
  action: "save",
  company: "Restaurant",
  stream: "account_card",
  paymentMethod: "bank_transfer",
  receiptKind: "business",
  receiptDate: "2099-11-01",
  vendor: "Synthetic Canonical PDF",
  grossAmountCents: "4321",
});
const page = (width, height, step, seed, text) => {
  const pixels = new Uint8Array(width * height).fill(255);
  for (let index = seed; index < pixels.length; index += step) pixels[index] = 0;
  return { pixels, width, height, text };
};
const workingBlob = await buildBlackWhitePdf([
  page(540, 760, 61, 3, "Synthetic Rechnung Seite 1 von 2"),
  page(620, 820, 73, 5, "Synthetic Rechnung Seite 2 von 2 Gesamt 43,21 EUR"),
]);
const workingBytes = Buffer.from(await workingBlob.arrayBuffer());
const originalPdf = await PDFDocument.create();
const font = await originalPdf.embedFont(StandardFonts.Helvetica);
for (const text of ["Original Seite eins", "Original Seite zwei"]) {
  const originalPage = originalPdf.addPage([420, 595]);
  originalPage.drawText(text, { x: 35, y: 520, size: 16, font });
}
const originalBytes = Buffer.from(await originalPdf.save({ useObjectStreams: true }));

const stageOriginal = async () => {
  const response = await fetch(`${baseUrl}/api/receipt-sources`, {
    method: "POST",
    headers: {
      ...cookie(adminSession),
      "Content-Type": "application/pdf",
      "X-Receipt-Original-Filename": encodeURIComponent(sourceFilename),
      "X-Receipt-Source-Label": encodeURIComponent(sourceFilename),
      "X-Receipt-Source-Position": "0",
      "X-Receipt-Source-Sha256": createHash("sha256").update(originalBytes).digest("hex"),
    },
    body: originalBytes,
  });
  const body = await response.json();
  assert.ok([200, 201].includes(response.status), JSON.stringify(body));
  assert.match(body.sourceId, /^[0-9a-f-]{20,}$/i);
  return body.sourceId;
};
const headers = (quality = "passed", sourceId = "") => ({
  "Content-Type": "application/pdf",
  "X-Receipt-Filename": encodeURIComponent(workingFilename),
  "X-Receipt-Source-Type": "existing_pdf",
  "X-Receipt-Source-Filenames": encodeURIComponent(sourceFilename),
  "X-Receipt-Page-Count": "2",
  "X-Receipt-Quality-Status": quality,
  ...(sourceId ? { "X-Receipt-Original-Source-Ids": sourceId } : {}),
  ...cookie(adminSession),
});

const imageAttempt = await fetch(`${baseUrl}/api/receipts?${query}`, {
  method: "POST",
  headers: { ...headers(), "Content-Type": "image/jpeg", "X-Receipt-Filename": encodeURIComponent("must-not-persist.jpg"), "X-Receipt-Source-Type": "scanned_images", "X-Receipt-Page-Count": "1" },
  body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
});
assert.equal(imageAttempt.status, 400);

const qualityAttempt = await fetch(`${baseUrl}/api/receipts?${query}`, { method: "POST", headers: headers("review_required"), body: workingBytes });
assert.equal(qualityAttempt.status, 422);

const corruptAttempt = await fetch(`${baseUrl}/api/receipts?${query}`, {
  method: "POST",
  headers: { ...headers(), "X-Receipt-Filename": encodeURIComponent("corrupt.pdf"), "X-Receipt-Page-Count": "1" },
  body: Buffer.from("%PDF-1.7\nnot-a-page\n%%EOF"),
});
assert.equal(corruptAttempt.status, 400);

const sourceId = await stageOriginal();
const upload = await fetch(`${baseUrl}/api/receipts?${query}`, { method: "POST", headers: headers("passed", sourceId), body: workingBytes });
const uploadBody = await upload.json();
assert.equal(upload.status, 201, JSON.stringify(uploadBody));
assert.equal(uploadBody.record.filename, workingFilename);
assert.equal(uploadBody.record.contentType, "application/pdf");
assert.equal(uploadBody.record.canonicalSourceType, "existing_pdf");
assert.equal(uploadBody.record.canonicalPageCount, 2);
assert.equal(uploadBody.record.scanQualityStatus, "passed");
assert.equal(uploadBody.record.workingCopyVersion, "sw-v2");
assert.equal(uploadBody.record.ocrTextStatus, "present");

const adminFile = await fetch(`${baseUrl}/api/receipt-file?id=${uploadBody.record.id}`, { headers: cookie(adminSession) });
assert.equal(adminFile.status, 200);
assert.equal(adminFile.headers.get("content-type"), "application/pdf");
assert.equal(adminFile.headers.get("x-rg-document-variant"), "working-copy");
assert.match(adminFile.headers.get("cache-control") ?? "", /no-store/);
assert.equal(adminFile.headers.get("x-content-type-options"), "nosniff");
assert.deepEqual(Buffer.from(await adminFile.arrayBuffer()), workingBytes, "viewer must serve the normalized working copy");

const adminSource = await fetch(`${baseUrl}/api/receipt-file?id=${uploadBody.record.id}&sourceId=${sourceId}`, { headers: cookie(adminSession) });
assert.equal(adminSource.status, 200);
assert.equal(adminSource.headers.get("x-rg-document-variant"), "original-source");
assert.deepEqual(Buffer.from(await adminSource.arrayBuffer()), originalBytes, "protected original bytes must remain exact");

const employeeFile = await fetch(`${baseUrl}/api/receipt-file?id=${uploadBody.record.id}`, { headers: cookie(employeeSession) });
assert.equal(employeeFile.status, 403);
const employeeSource = await fetch(`${baseUrl}/api/receipt-file?id=${uploadBody.record.id}&sourceId=${sourceId}`, { headers: cookie(employeeSession) });
assert.equal(employeeSource.status, 403);

const list = await fetch(`${baseUrl}/api/receipts?stream=all`, { headers: cookie(adminSession) }).then((response) => response.json());
assert.equal(list.records.filter((record) => record.filename === workingFilename).length, 1);
assert.equal(list.records.some((record) => record.filename === "must-not-persist.jpg" || record.filename === "corrupt.pdf"), false);

console.log(JSON.stringify({
  image_direct_upload: "rejected",
  unreadable_quality_gate: "rejected",
  corrupt_pdf: "rejected",
  multipage_pdf: 2,
  working_copy: "sw-v2",
  ocr_text_layer: "present",
  protected_original: "exact",
  admin_working_file: "ok",
  admin_original_file: "ok",
  employee_working_file: "403",
  employee_original_file: "403",
  persisted_records: 1,
  real_financial_data_changed: false,
}));
