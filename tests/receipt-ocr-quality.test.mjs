import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("bulk and single upload send OCR from the source channel, not the normalized PDF", async () => {
  const [bulk, page] = await Promise.all([
    readFile(new URL("../app/bulk-receipt-upload.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(bulk, /action: "extract_source"/);
  assert.match(bulk, /const ocrFile = canonical\.ocrFile/);
  assert.doesNotMatch(bulk, /canonical\.qualityStatus === "passed" \? await extractionRequest/);
  assert.match(page, /action === "extract" \? "extract_source" : action/);
  assert.match(page, /canonical\.ocrFile/);
  assert.match(page, /OCR-Prüfdaten wurden trotz Scanwarnung ermittelt/);
});

test("server OCR source path is non-persistent, type-limited and runs before canonical storage validation", async () => {
  const route = await readFile(new URL("../app/api/receipts/route.ts", import.meta.url), "utf8");
  const sourceBranch = route.indexOf('if (action === "extract_source")');
  const canonicalGate = route.indexOf('if (!canonicalSourceType)');
  assert.ok(sourceBranch >= 0 && canonicalGate > sourceBranch);
  assert.match(route, /JPEG-, PNG-, WebP- oder sichere PDF-Dateien/);
  assert.match(route, /persisted: false/);
});
