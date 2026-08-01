import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { extractReceiptZip, inspectReceiptZip, sortBulkReviewItems } from "../app/receipt-bulk-zip.ts";

const tinyPdf = (label = "one") => strToU8(`%PDF-1.7\n${label}\n%%EOF`);
const archiveFile = (entries, name = "batch.zip", level = 6) => {
  const bytes = zipSync(entries, { level });
  return new File([Uint8Array.from(bytes).buffer], name, { type: "application/zip" });
};

test("accepts a safe ZIP with 62 receipt files and preserves central-directory order", async () => {
  const entries = Object.fromEntries(Array.from({ length: 62 }, (_, index) => [`monat/beleg-${String(index + 1).padStart(2, "0")}.pdf`, tinyPdf(String(index))]));
  const file = archiveFile(entries);
  const inspected = inspectReceiptZip(new Uint8Array(await file.arrayBuffer()));
  assert.equal(inspected.documents.length, 62);
  assert.equal(inspected.documents[0].safePath, "monat/beleg-01.pdf");
  assert.equal(inspected.documents[61].safePath, "monat/beleg-62.pdf");
  const extracted = await extractReceiptZip(file);
  assert.equal(extracted.entries.length, 62);
  assert.equal(extracted.entries[0].archivePath, "monat/beleg-01.pdf");
  assert.equal(extracted.entries[0].file.type, "application/pdf");
});

test("accepts exactly 80 documents and rejects 81 with the document limit", async () => {
  const exact = archiveFile(Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`80/beleg-${index + 1}.pdf`, tinyPdf(String(index))])), "exact-80.zip", 0);
  assert.equal(inspectReceiptZip(new Uint8Array(await exact.arrayBuffer())).documents.length, 80);

  const tooMany = archiveFile(Object.fromEntries(Array.from({ length: 81 }, (_, index) => [`81/beleg-${index + 1}.pdf`, tinyPdf(String(index))])), "too-many.zip", 0);
  const tooManyBytes = new Uint8Array(await tooMany.arrayBuffer());
  assert.throws(() => inspectReceiptZip(tooManyBytes), /81 Belegdateien; ein Batch darf höchstens 80 Belege/);
});

test("rejects Zip-Slip, absolute paths, executables, unknown files and nested archives", async () => {
  const cases = [
    [{ "../evil.pdf": tinyPdf() }, /Unsicherer ZIP-Pfad/],
    [{ "/absolute.pdf": tinyPdf() }, /absoluten oder ungültigen Dateipfad/],
    [{ "run.exe": strToU8("MZ") }, /Ausführbare Datei/],
    [{ "notes.txt": strToU8("text") }, /Unbekannter Dateityp/],
    [{ "nested.zip": strToU8("PK") }, /Verschachteltes Archiv/],
  ];
  for (const [entries, pattern] of cases) {
    const bytes = new Uint8Array(await archiveFile(entries).arrayBuffer());
    assert.throws(() => inspectReceiptZip(bytes), pattern);
  }
});

test("rejects compressed bombs without weakening byte or ratio limits", async () => {
  const bomb = archiveFile({ "bomb.pdf": new Uint8Array(2 * 1024 * 1024).fill(65) }, "bomb.zip", 9);
  const bombBytes = new Uint8Array(await bomb.arrayBuffer());
  assert.throws(() => inspectReceiptZip(bombBytes), /Kompressionsverhältnis/);
});

test("distinguishes entry limit, malformed central directory and City placeholder files", async () => {
  const entryFlood = archiveFile(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`folder-${index}/`, new Uint8Array()])), "entry-flood.zip", 0);
  const entryFloodBytes = new Uint8Array(await entryFlood.arrayBuffer());
  assert.throws(() => inspectReceiptZip(entryFloodBytes), /101 Einträge; erlaubt sind höchstens 100 Einträge/);

  const valid = new Uint8Array(await archiveFile({ "beleg.pdf": tinyPdf() }, "broken-central.zip", 0).arrayBuffer());
  const broken = Uint8Array.from(valid);
  const view = new DataView(broken.buffer);
  let eocd = broken.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd -= 1;
  view.setUint32(eocd + 16, eocd + 1, true);
  assert.throws(() => inspectReceiptZip(broken), /Zentralverzeichnis ist ungültig oder liegt außerhalb/);

  const cityEntries = { "City/echter-beleg.jpg": strToU8("real-image") };
  for (let index = 1; index <= 61; index += 1) cityEntries[`City/Placeholder-${String(index).padStart(2, "0")}.jpg`] = new Uint8Array();
  const city = archiveFile(cityEntries, "Belege City Apartments.zip", 0);
  const cityBytes = new Uint8Array(await city.arrayBuffer());
  assert.throws(() => inspectReceiptZip(cityBytes), (error) => {
    assert.match(error.message, /61 leere Placeholder-Dateien \(0 Byte\)/);
    assert.match(error.message, /City\/Placeholder-01\.jpg/);
    assert.match(error.message, /vollständig lokal geladenen Originaldateien neu als ZIP exportieren/);
    assert.doesNotMatch(error.message, /Zentralverzeichnis|zu viele Einträge/);
    return true;
  });
});

test("reports intentionally ignored macOS metadata instead of dropping it silently", async () => {
  const file = archiveFile({ "__MACOSX/._beleg.pdf": strToU8("metadata"), "beleg.pdf": tinyPdf() });
  const extracted = await extractReceiptZip(file);
  assert.equal(extracted.entries.length, 1);
  assert.equal(extracted.warnings.length, 1);
  assert.match(extracted.warnings[0], /bewusst ignoriert/);
});

test("sorts review rows chronologically with unknown dates at the end", () => {
  const sorted = sortBulkReviewItems([
    { id: "unknown", receiptDate: null, position: 0 },
    { id: "older", receiptDate: "2026-07-02", position: 1 },
    { id: "newer", receiptDate: "2026-07-30", position: 2 },
    { id: "unknown-later", receiptDate: null, position: 3 },
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["newer", "older", "unknown", "unknown-later"]);
});
