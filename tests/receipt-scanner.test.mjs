import assert from "node:assert/strict";
import test from "node:test";
import {
  adaptiveBlackWhite,
  addOcrTextLayer,
  buildBlackWhitePdf,
  createCanonicalReceipt,
  chooseOcrInput,
  detectDocumentCorners,
  enhanceGrayscale,
  isSupportedImageFile,
  scanQualityIssues,
  validatePdfBytes,
  validateReceiptSelection,
} from "../app/receipt-scanner.ts";
import { validateCanonicalReceiptPdf } from "../db/canonical-receipt-pdf.ts";

const imageFile = (name, type) => new File([new Uint8Array([1, 2, 3])], name, { type });

test("accepts all required image formats and preserves selection order", () => {
  const files = [
    imageFile("a.jpg", "image/jpeg"),
    imageFile("b.png", "image/png"),
    imageFile("c.heic", "image/heic"),
    imageFile("d.webp", "image/webp"),
  ];
  assert.ok(files.every(isSupportedImageFile));
  assert.equal(validateReceiptSelection(files), "scanned_images");
  assert.throws(() => validateReceiptSelection([files[0], new File(["%PDF-x"], "mix.pdf", { type: "application/pdf" })]), /nicht mit Bildseiten gemischt/);
});

test("adaptive scanner creates strict black-white pixels through shadows and thermal-receipt contrast", () => {
  const width = 640; const height = 900;
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const shadow = Math.round(55 * x / width);
      const textStripe = y > 100 && y < 800 && y % 65 < 9 && x > 70 && x < 560;
      gray[y * width + x] = textStripe ? 72 + Math.round(shadow * 0.25) : 205 - shadow;
    }
  }
  const result = adaptiveBlackWhite(gray, width, height);
  assert.ok(result.contrast >= 30);
  assert.ok(result.pixels.every((value) => value === 0 || value === 255));
  const blackRatio = result.pixels.reduce((sum, value) => sum + (value === 0 ? 1 : 0), 0) / result.pixels.length;
  assert.ok(blackRatio > 0.02 && blackRatio < 0.5, `unexpected black ratio ${blackRatio}`);
});

test("OCR enhancement preserves continuous gray levels and direct source bytes", async () => {
  const gray = Uint8Array.from({ length: 256 }, (_, index) => index);
  const enhanced = enhanceGrayscale(gray);
  assert.ok(new Set(enhanced).size > 100, "grayscale tones must not collapse to binary pixels");
  assert.ok(enhanced.some((value) => value > 0 && value < 255));

  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  const original = new File([jpegBytes], "thermobeleg.jpg", { type: "image/jpeg" });
  const fallback = new File(["%PDF-fallback"], "fallback.pdf", { type: "application/pdf" });
  const selected = chooseOcrInput([original], fallback);
  assert.equal(selected.strategy, "original_image");
  assert.equal(selected.file, original);
  assert.deepEqual(new Uint8Array(await selected.file.arrayBuffer()), jpegBytes);
});

test("detects a skewed document quadrilateral and gates unreadable scans", () => {
  const width = 700; const height = 900;
  const gray = new Uint8Array(width * height).fill(28);
  const leftAt = (y) => Math.round(90 + y * 0.05);
  const rightAt = (y) => Math.round(620 - y * 0.08);
  for (let y = 90; y < 830; y += 1) for (let x = leftAt(y); x <= rightAt(y); x += 1) gray[y * width + x] = 232;
  const corners = detectDocumentCorners(gray, width, height);
  assert.ok(corners.confidence >= 0.14, `edge confidence ${corners.confidence}`);
  assert.ok(corners.topLeft[0] < corners.topRight[0]);
  assert.ok(corners.bottomLeft[0] < corners.bottomRight[0]);

  const flat = new Uint8Array(300 * 400).fill(180);
  const blackWhite = new Uint8Array(flat.length).fill(255);
  const issues = scanQualityIssues(flat, blackWhite, 300, 400, 0, 0, 1);
  assert.ok(issues.some((issue) => issue.code === "low_resolution"));
  assert.ok(issues.some((issue) => issue.code === "low_contrast"));
  assert.ok(issues.some((issue) => issue.code === "weak_document_edges"));
  assert.ok(issues.some((issue) => issue.code === "empty_or_overfilled"));
});

test("builds ordered multipage canonical PDF and validates server-side safety", async () => {
  const pageOne = new Uint8Array(540 * 760).fill(255);
  const pageTwo = new Uint8Array(620 * 820).fill(255);
  for (let index = 0; index < pageOne.length; index += 53) pageOne[index] = 0;
  for (let index = 0; index < pageTwo.length; index += 47) pageTwo[index] = 0;
  const blob = await buildBlackWhitePdf([
    { pixels: pageOne, width: 540, height: 760 },
    { pixels: pageTwo, width: 620, height: 820 },
  ]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(validatePdfBytes(bytes), 2);
  assert.equal((await validateCanonicalReceiptPdf(bytes, "scan.pdf", "application/pdf")).pageCount, 2);
  await assert.rejects(() => validateCanonicalReceiptPdf(bytes, "scan.jpg", "image/jpeg"), /ausschließlich als kanonisches PDF/);
});

test("adds a validated OCR text layer to an image-derived working PDF", async () => {
  const pixels = new Uint8Array(540 * 760).fill(255);
  for (let index = 0; index < pixels.length; index += 37) pixels[index] = 0;
  const blob = await buildBlackWhitePdf([{ pixels, width: 540, height: 760 }]);
  const canonical = { file: new File([blob], "bild-arbeitsfassung.pdf", { type: "application/pdf" }), sourceType: "scanned_images", sourceFilenames: ["bild.jpg"], pageCount: 1, qualityStatus: "passed", issues: [], ocrTextPresent: false };
  const withText = await addOcrTextLayer(canonical, "Nahkauf Philippi 01.07.2026 Gesamtbetrag 30,01 EUR");
  assert.equal(withText.ocrTextPresent, true);
  const validated = await validateCanonicalReceiptPdf(await withText.file.arrayBuffer(), withText.file.name, withText.file.type);
  assert.equal(validated.ocrTextPresent, true);
  assert.equal(validated.workingCopyVersion, "sw-v2");
});

test("renders a native PDF into a new searchable black-white working copy", async () => {
  const blob = await buildBlackWhitePdf([{ pixels: new Uint8Array(520 * 700).fill(255), width: 520, height: 700 }]);
  const original = new File([blob], "lieferant.pdf", { type: "application/pdf", lastModified: 1234 });
  const pixels = new Uint8Array(620 * 820).fill(255);
  for (let index = 0; index < pixels.length; index += 41) pixels[index] = 0;
  const canonical = await createCanonicalReceipt([original], { pdfRenderer: async () => ({ pages: [{ pixels, width: 620, height: 820, text: "Lieferant Rechnung Gesamt 30,01 EUR" }], issues: [] }) });
  assert.equal(canonical.sourceType, "existing_pdf");
  assert.equal(canonical.ocrStrategy, "source_pdf");
  assert.equal(canonical.ocrFile, original);
  assert.notEqual(canonical.file, original);
  assert.notDeepEqual(new Uint8Array(await canonical.file.arrayBuffer()), new Uint8Array(await original.arrayBuffer()));
  assert.equal(canonical.ocrTextPresent, true);
  assert.match(new TextDecoder("latin1").decode(await canonical.file.arrayBuffer()), /RG_GROUP_CANONICAL_SW_PDF_V2_OCR_TEXT/);
});

test("normalizes every page of a modern multipage PDF in source order", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const document = await PDFDocument.create();
  document.addPage([420, 595]);
  document.addPage([595, 842]);
  const bytes = await document.save({ useObjectStreams: true });
  const original = new File([Uint8Array.from(bytes).buffer], "modern-object-stream.pdf", { type: "application/pdf" });
  const page = (text) => ({ pixels: new Uint8Array(600 * 800).fill(255), width: 600, height: 800, text });
  const canonical = await createCanonicalReceipt([original], { pdfRenderer: async () => ({ pages: [page("Seite eins"), page("Seite zwei")], issues: [] }) });
  assert.equal(canonical.pageCount, 2);
  assert.notEqual(canonical.file, original);
  assert.notDeepEqual(new Uint8Array(await canonical.file.arrayBuffer()), new Uint8Array(bytes));
  assert.equal(validatePdfBytes(new Uint8Array(await canonical.file.arrayBuffer())), 2);
  await assert.rejects(() => validateCanonicalReceiptPdf(bytes, original.name, original.type), /keine bestätigte Schwarz-Weiß-Arbeitsfassung/);
});

test("rejects active PDF content at the server boundary", async () => {
  const blob = await buildBlackWhitePdf([{ pixels: new Uint8Array(520 * 700).fill(255), width: 520, height: 700 }]);
  const base = new TextDecoder("latin1").decode(await blob.arrayBuffer());
  const active = new TextEncoder().encode(base.replace("%%EOF", "/JavaScript true\n%%EOF"));
  await assert.rejects(() => validateCanonicalReceiptPdf(active, "unsafe.pdf", "application/pdf"), /aktive, verschlüsselte oder eingebettete Inhalte/);
});
