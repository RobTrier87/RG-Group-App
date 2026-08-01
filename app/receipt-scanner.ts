export type ReceiptScanIssue = {
  page: number;
  code: "low_resolution" | "low_contrast" | "blurred" | "weak_document_edges" | "empty_or_overfilled";
  message: string;
};

export type CanonicalReceipt = {
  file: File;
  ocrFile: File;
  ocrStrategy: "original_image" | "source_pdf" | "enhanced_grayscale_pdf";
  sourceType: "existing_pdf" | "scanned_images";
  sourceFilenames: string[];
  pageCount: number;
  qualityStatus: "passed" | "review_required";
  issues: ReceiptScanIssue[];
  ocrTextPresent: boolean;
  originalSourceIds?: string[];
};

export type DocumentCorners = {
  topLeft: [number, number];
  topRight: [number, number];
  bottomRight: [number, number];
  bottomLeft: [number, number];
  confidence: number;
};

const imageExtensions = new Set(["jpg", "jpeg", "png", "heic", "heif", "webp"]);
const imageTypes = new Set(["image/jpeg", "image/jpg", "image/png", "image/heic", "image/heif", "image/webp"]);
const maxSourceBytes = 25 * 1024 * 1024;
const maxPages = 25;
const maxDimension = 1800;
const maxDirectOcrBytes = 8 * 1024 * 1024;
const canonicalSubject = "RG_GROUP_CANONICAL_SW_PDF_V2_OCR_TEXT";
const canonicalSubjectWithoutText = "RG_GROUP_CANONICAL_SW_PDF_V2_NO_TEXT";

const extension = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

export function isPdfFile(file: Pick<File, "name" | "type">) {
  return file.type.toLowerCase() === "application/pdf" || extension(file.name) === "pdf";
}

export function isSupportedImageFile(file: Pick<File, "name" | "type">) {
  return imageTypes.has(file.type.toLowerCase()) || imageExtensions.has(extension(file.name));
}

export function validateReceiptSelection(files: Array<Pick<File, "name" | "type" | "size">>) {
  if (!files.length) throw new Error("Bitte wähle mindestens eine Belegseite aus.");
  if (files.length > maxPages) throw new Error(`Ein Beleg darf höchstens ${maxPages} Seiten enthalten.`);
  if (files.some((file) => !file.size || file.size > maxSourceBytes)) throw new Error("Eine ausgewählte Seite ist leer oder größer als 25 MB.");
  const pdfs = files.filter(isPdfFile);
  if (pdfs.length) {
    if (files.length !== 1) throw new Error("Eine PDF-Quelle wird als eigenes Dokument normalisiert und kann nicht mit Bildseiten gemischt werden.");
    return "existing_pdf" as const;
  }
  if (files.some((file) => !isSupportedImageFile(file))) throw new Error("Erlaubt sind PDF, JPEG/JPG, PNG, HEIC/HEIF und WebP.");
  return "scanned_images" as const;
}

export function validatePdfBytes(bytes: Uint8Array) {
  if (bytes.byteLength < 12) throw new Error("Das PDF ist leer oder unvollständig.");
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 16)));
  const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
  if (!header.startsWith("%PDF-")) throw new Error("Die Datei hat keinen gültigen PDF-Kopf.");
  if (!tail.includes("%%EOF")) throw new Error("Das PDF ist unvollständig und hat kein gültiges Dateiende.");
  const text = new TextDecoder("latin1").decode(bytes);
  const pageCount = (text.match(/\/Type\s*\/Page\b/g) ?? []).length;
  if (!pageCount || pageCount > maxPages) throw new Error("Das PDF enthält keine gültige oder zu viele Belegseiten.");
  return pageCount;
}

async function validateExistingPdfBytes(bytes: Uint8Array) {
  if (bytes.byteLength < 12) throw new Error("Das PDF ist leer oder unvollständig.");
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 16)));
  const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
  if (!header.startsWith("%PDF-") || !tail.includes("%%EOF")) throw new Error("Das PDF ist unvollständig oder strukturell ungültig.");
  try {
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: true });
    const pageCount = pdf.getPageCount();
    if (!pageCount || pageCount > maxPages) throw new Error("PAGE_COUNT");
    return pageCount;
  } catch {
    throw new Error("Das PDF ist beschädigt, verschlüsselt oder enthält keine gültigen Belegseiten.");
  }
}

export type CanonicalPage = { pixels: Uint8Array; width: number; height: number; text?: string };
export type ReceiptScannerOptions = { pdfRenderer?: (file: File) => Promise<{ pages: CanonicalPage[]; issues: ReceiptScanIssue[] }> };

function searchableText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e\n\r\t]/g, " ")
    .replace(/[\s\u0000]+/g, " ")
    .trim()
    .slice(0, 16_000);
}

function pdfLiteral(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

async function renderPdfPages(file: File): Promise<{ pages: CanonicalPage[]; issues: ReceiptScanIssue[] }> {
  const [{ getDocument, GlobalWorkerOptions }, workerModule] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = workerModule.default;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await validateExistingPdfBytes(bytes);
  let documentHandle: Awaited<ReturnType<typeof getDocument>["promise"]>;
  try {
    documentHandle = await getDocument({ data: bytes }).promise;
  } catch {
    throw new Error("Das PDF konnte nicht sicher gerendert werden. Es wurde nicht gespeichert.");
  }
  if (!documentHandle.numPages || documentHandle.numPages > maxPages) throw new Error("Das PDF enthält keine gültige oder zu viele Belegseiten.");
  const pages: CanonicalPage[] = [];
  const issues: ReceiptScanIssue[] = [];
  try {
    for (let index = 1; index <= documentHandle.numPages; index += 1) {
      const page = await documentHandle.getPage(index);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(2.4, maxDimension / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({ scale: Math.max(1, scale) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
      if (!context) throw new Error("Der lokale PDF-Scanner ist in diesem Browser nicht verfügbar.");
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const gray = grayscaleFromRgba(context.getImageData(0, 0, canvas.width, canvas.height).data);
      const blackWhite = adaptiveBlackWhite(gray, canvas.width, canvas.height);
      const textContent = await page.getTextContent();
      const text = searchableText(textContent.items.map((item) => "str" in item ? item.str : "").join(" "));
      pages.push({ pixels: enhanceGrayscale(gray), width: canvas.width, height: canvas.height, text });
      issues.push(...scanQualityIssues(gray, blackWhite.pixels, canvas.width, canvas.height, 1, blackWhite.contrast, index));
      page.cleanup();
    }
  } finally {
    await documentHandle.cleanup();
  }
  return { pages, issues };
}

export function grayscaleFromRgba(data: Uint8ClampedArray) {
  const gray = new Uint8Array(data.length / 4);
  for (let source = 0, target = 0; source < data.length; source += 4, target += 1) {
    gray[target] = Math.round(data[source] * 0.299 + data[source + 1] * 0.587 + data[source + 2] * 0.114);
  }
  return gray;
}

function percentile(values: Uint8Array, fraction: number) {
  const histogram = new Uint32Array(256);
  for (const value of values) histogram[value] += 1;
  const target = Math.max(0, Math.min(values.length - 1, Math.round(values.length * fraction)));
  let cumulative = 0;
  for (let value = 0; value < 256; value += 1) {
    cumulative += histogram[value];
    if (cumulative > target) return value;
  }
  return 255;
}

export function detectDocumentCorners(gray: Uint8Array, width: number, height: number): DocumentCorners {
  const step = Math.max(1, Math.floor(Math.min(width, height) / 500));
  let sumStrength = 0;
  let sampleCount = 0;
  const candidates: Array<{ x: number; y: number; strength: number }> = [];
  for (let y = step; y < height - step; y += step) {
    for (let x = step; x < width - step; x += step) {
      const index = y * width + x;
      const gx = gray[index + step] - gray[index - step];
      const gy = gray[index + step * width] - gray[index - step * width];
      const strength = Math.abs(gx) + Math.abs(gy);
      sumStrength += strength;
      sampleCount += 1;
      if (strength >= 46) candidates.push({ x, y, strength });
    }
  }
  const fallback: DocumentCorners = {
    topLeft: [0, 0], topRight: [width - 1, 0], bottomRight: [width - 1, height - 1], bottomLeft: [0, height - 1], confidence: 0,
  };
  if (candidates.length < 12) return fallback;
  const byMinSum = candidates.reduce((best, point) => point.x + point.y < best.x + best.y ? point : best);
  const byMaxSum = candidates.reduce((best, point) => point.x + point.y > best.x + best.y ? point : best);
  const byMaxDiff = candidates.reduce((best, point) => point.x - point.y > best.x - best.y ? point : best);
  const byMinDiff = candidates.reduce((best, point) => point.x - point.y < best.x - best.y ? point : best);
  const area = Math.abs(
    byMinSum.x * byMaxDiff.y + byMaxDiff.x * byMaxSum.y + byMaxSum.x * byMinDiff.y + byMinDiff.x * byMinSum.y
    - byMinSum.y * byMaxDiff.x - byMaxDiff.y * byMaxSum.x - byMaxSum.y * byMinDiff.x - byMinDiff.y * byMinSum.x,
  ) / 2;
  const coverage = area / Math.max(1, width * height);
  const edgeDensity = candidates.length / Math.max(1, sampleCount);
  const meanStrength = sumStrength / Math.max(1, sampleCount);
  const confidence = Math.min(1, coverage * 0.9 + edgeDensity * 2.5 + meanStrength / 180);
  if (coverage < 0.18) return fallback;
  return {
    topLeft: [byMinSum.x, byMinSum.y],
    topRight: [byMaxDiff.x, byMaxDiff.y],
    bottomRight: [byMaxSum.x, byMaxSum.y],
    bottomLeft: [byMinDiff.x, byMinDiff.y],
    confidence,
  };
}

function distance(a: [number, number], b: [number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function solveLinear(matrix: number[][], values: number[]) {
  const size = values.length;
  const augmented = matrix.map((row, index) => [...row, values[index]]);
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const divisor = augmented[column][column];
    if (Math.abs(divisor) < 1e-9) throw new Error("Die Belegkanten konnten nicht stabil entzerrt werden.");
    for (let index = column; index <= size; index += 1) augmented[column][index] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = augmented[row][column];
      for (let index = column; index <= size; index += 1) augmented[row][index] -= factor * augmented[column][index];
    }
  }
  return augmented.map((row) => row[size]);
}

function homographyForOutput(corners: DocumentCorners, width: number, height: number) {
  const targets: Array<[number, number]> = [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]];
  const sources = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft];
  const matrix: number[][] = [];
  const values: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const [x, y] = targets[index];
    const [u, v] = sources[index];
    matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); values.push(u);
    matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]); values.push(v);
  }
  return solveLinear(matrix, values);
}

export function perspectiveCorrect(gray: Uint8Array, sourceWidth: number, sourceHeight: number, corners: DocumentCorners) {
  const outputWidth = Math.max(320, Math.min(maxDimension, Math.round(Math.max(distance(corners.topLeft, corners.topRight), distance(corners.bottomLeft, corners.bottomRight)))));
  const outputHeight = Math.max(420, Math.min(maxDimension * 2, Math.round(Math.max(distance(corners.topLeft, corners.bottomLeft), distance(corners.topRight, corners.bottomRight)))));
  const transform = homographyForOutput(corners, outputWidth, outputHeight);
  const output = new Uint8Array(outputWidth * outputHeight);
  for (let y = 0; y < outputHeight; y += 1) {
    for (let x = 0; x < outputWidth; x += 1) {
      const denominator = transform[6] * x + transform[7] * y + 1;
      const sourceX = Math.max(0, Math.min(sourceWidth - 1, (transform[0] * x + transform[1] * y + transform[2]) / denominator));
      const sourceY = Math.max(0, Math.min(sourceHeight - 1, (transform[3] * x + transform[4] * y + transform[5]) / denominator));
      const x0 = Math.floor(sourceX); const y0 = Math.floor(sourceY);
      const x1 = Math.min(sourceWidth - 1, x0 + 1); const y1 = Math.min(sourceHeight - 1, y0 + 1);
      const dx = sourceX - x0; const dy = sourceY - y0;
      output[y * outputWidth + x] = Math.round(
        gray[y0 * sourceWidth + x0] * (1 - dx) * (1 - dy)
        + gray[y0 * sourceWidth + x1] * dx * (1 - dy)
        + gray[y1 * sourceWidth + x0] * (1 - dx) * dy
        + gray[y1 * sourceWidth + x1] * dx * dy,
      );
    }
  }
  return { gray: output, width: outputWidth, height: outputHeight };
}

export function adaptiveBlackWhite(gray: Uint8Array, width: number, height: number) {
  const low = percentile(gray, 0.04);
  const high = percentile(gray, 0.96);
  const range = Math.max(1, high - low);
  const enhanced = new Uint8Array(gray.length);
  for (let index = 0; index < gray.length; index += 1) enhanced[index] = Math.max(0, Math.min(255, Math.round((gray[index] - low) * 255 / range)));
  const integral = new Uint32Array((width + 1) * (height + 1));
  for (let y = 1; y <= height; y += 1) {
    let rowSum = 0;
    for (let x = 1; x <= width; x += 1) {
      rowSum += enhanced[(y - 1) * width + x - 1];
      integral[y * (width + 1) + x] = integral[(y - 1) * (width + 1) + x] + rowSum;
    }
  }
  const radius = Math.max(8, Math.round(Math.min(width, height) / 28));
  const output = new Uint8Array(gray.length);
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - radius); const bottom = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - radius); const right = Math.min(width - 1, x + radius);
      const sum = integral[(bottom + 1) * (width + 1) + right + 1] - integral[top * (width + 1) + right + 1] - integral[(bottom + 1) * (width + 1) + left] + integral[top * (width + 1) + left];
      const mean = sum / ((right - left + 1) * (bottom - top + 1));
      output[y * width + x] = enhanced[y * width + x] < mean - 10 ? 0 : 255;
    }
  }
  return { pixels: output, contrast: high - low };
}

// Keep continuous gray levels for OCR and the working PDF. A hard 0/255
// threshold is still useful for the quality gate, but it can erase faint
// thermal text, anti-aliased characters and colored stamps.
export function enhanceGrayscale(gray: Uint8Array) {
  const low = percentile(gray, 0.01);
  const high = percentile(gray, 0.99);
  const range = high - low;
  if (range < 20) return Uint8Array.from(gray);
  const output = new Uint8Array(gray.length);
  for (let index = 0; index < gray.length; index += 1) {
    const normalized = Math.max(0, Math.min(1, (gray[index] - low) / range));
    output[index] = Math.round(255 * Math.pow(normalized, 0.92));
  }
  return output;
}

export function chooseOcrInput(originalFiles: File[], enhancedPdf: File) {
  if (originalFiles.length !== 1) return { file: enhancedPdf, strategy: "enhanced_grayscale_pdf" as const };
  const source = originalFiles[0];
  if (isPdfFile(source) && source.size <= maxDirectOcrBytes) return { file: source, strategy: "source_pdf" as const };
  const mime = source.type.toLowerCase();
  const directImage = ["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(mime)
    || ["jpg", "jpeg", "png", "webp"].includes(extension(source.name));
  if (directImage && source.size <= maxDirectOcrBytes) return { file: source, strategy: "original_image" as const };
  return { file: enhancedPdf, strategy: "enhanced_grayscale_pdf" as const };
}

export function scanQualityIssues(gray: Uint8Array, blackWhite: Uint8Array, width: number, height: number, edgeConfidence: number, contrast: number, page: number) {
  const issues: ReceiptScanIssue[] = [];
  if (width < 500 || height < 650) issues.push({ page, code: "low_resolution", message: `Seite ${page}: Auflösung zu gering – bitte näher und ruhig erneut scannen.` });
  if (contrast < 30) issues.push({ page, code: "low_contrast", message: `Seite ${page}: Zu wenig Kontrast – Thermobeleg bitte gleichmäßig beleuchten.` });
  let gradient = 0;
  for (let y = 1; y < height; y += 2) for (let x = 1; x < width; x += 2) gradient += Math.abs(gray[y * width + x] - gray[y * width + x - 1]) + Math.abs(gray[y * width + x] - gray[(y - 1) * width + x]);
  const sharpness = gradient / Math.max(1, Math.floor(width / 2) * Math.floor(height / 2));
  if (sharpness < 8) issues.push({ page, code: "blurred", message: `Seite ${page}: Aufnahme wirkt unscharf – bitte Kamera stabil halten.` });
  if (edgeConfidence < 0.14) issues.push({ page, code: "weak_document_edges", message: `Seite ${page}: Belegkanten nicht sicher erkannt – bitte auf kontrastreichen Untergrund legen.` });
  let black = 0;
  for (const value of blackWhite) if (value === 0) black += 1;
  const inkRatio = black / Math.max(1, blackWhite.length);
  if (inkRatio < 0.004 || inkRatio > 0.78) issues.push({ page, code: "empty_or_overfilled", message: `Seite ${page}: Inhalt voraussichtlich nicht lesbar – bitte Vorschau prüfen und neu scannen.` });
  return issues;
}

async function decodeImage(file: File) {
  let source: Blob = file;
  if (["heic", "heif"].includes(extension(file.name)) || /heic|heif/i.test(file.type)) {
    const heicModule = await import("heic2any");
    const converted = await heicModule.default({ blob: file, toType: "image/png", quality: 1 });
    source = Array.isArray(converted) ? converted[0] : converted;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`„${file.name}“ konnte nicht als Bild gelesen werden. Bitte Datei prüfen oder erneut aufnehmen.`);
  }
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Der lokale Dokumentenscanner ist in diesem Browser nicht verfügbar.");
  context.fillStyle = "white"; context.fillRect(0, 0, width, height); context.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  return { gray: grayscaleFromRgba(context.getImageData(0, 0, width, height).data), width, height };
}

async function deflate(bytes: Uint8Array) {
  if (typeof CompressionStream === "undefined") return { bytes, compressed: false };
  const stream = new Blob([Uint8Array.from(bytes).buffer]).stream().pipeThrough(new CompressionStream("deflate"));
  return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), compressed: true };
}

function ascii(value: string) { return new TextEncoder().encode(value); }

export async function buildBlackWhitePdf(pages: CanonicalPage[]) {
  if (!pages.length || pages.length > maxPages) throw new Error("Ungültige Anzahl Belegseiten.");
  const objects = new Map<number, Uint8Array>();
  const pageObjectIds: number[] = [];
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const imageId = 4 + index * 3; const contentId = imageId + 1; const pageId = imageId + 2;
    pageObjectIds.push(pageId);
    const encoded = await deflate(page.pixels);
    const imageHeader = `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceGray /BitsPerComponent 8${encoded.compressed ? " /Filter /FlateDecode" : ""} /Length ${encoded.bytes.length} >>\nstream\n`;
    const imageBytes = new Uint8Array(ascii(imageHeader).length + encoded.bytes.length + ascii("\nendstream").length);
    imageBytes.set(ascii(imageHeader)); imageBytes.set(encoded.bytes, ascii(imageHeader).length); imageBytes.set(ascii("\nendstream"), ascii(imageHeader).length + encoded.bytes.length);
    objects.set(imageId, imageBytes);
    const pageWidth = 595; const pageHeight = 842; const margin = 24;
    const scale = Math.min((pageWidth - margin * 2) / page.width, (pageHeight - margin * 2) / page.height);
    const drawWidth = page.width * scale; const drawHeight = page.height * scale;
    const x = (pageWidth - drawWidth) / 2; const y = (pageHeight - drawHeight) / 2;
    const hiddenText = searchableText(page.text ?? "");
    const textLayer = hiddenText ? `\nBT\n/F1 1 Tf\n3 Tr\n20 20 Td\n(${pdfLiteral(hiddenText)}) Tj\nET` : "";
    const content = `q\n${drawWidth.toFixed(3)} 0 0 ${drawHeight.toFixed(3)} ${x.toFixed(3)} ${y.toFixed(3)} cm\n/Im0 Do\nQ${textLayer}`;
    objects.set(contentId, ascii(`<< /Length ${ascii(content).length} >>\nstream\n${content}\nendstream`));
    objects.set(pageId, ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 ${imageId} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  objects.set(1, ascii("<< /Type /Catalog /Pages 2 0 R >>"));
  objects.set(2, ascii(`<< /Type /Pages /Count ${pages.length} /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] >>`));
  objects.set(3, ascii("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  const infoId = 4 + pages.length * 3;
  // The document is searchable only when every rendered page contributes
  // text. Otherwise the OCR pass completes the text layer for all pages.
  const hasTextLayer = pages.every((page) => Boolean(searchableText(page.text ?? "")));
  objects.set(infoId, ascii(`<< /Producer (RG Group SW Scanner) /Subject (${hasTextLayer ? canonicalSubject : canonicalSubjectWithoutText}) >>`));
  const highestId = infoId;
  const chunks: Uint8Array[] = [ascii("%PDF-1.7\n%âãÏÓ\n")];
  const offsets = new Array(highestId + 1).fill(0);
  let position = chunks[0].length;
  for (let id = 1; id <= highestId; id += 1) {
    const body = objects.get(id);
    if (!body) throw new Error("PDF-Aufbau unvollständig.");
    offsets[id] = position;
    const prefix = ascii(`${id} 0 obj\n`); const suffix = ascii("\nendobj\n");
    chunks.push(prefix, body, suffix); position += prefix.length + body.length + suffix.length;
  }
  const xrefOffset = position;
  let xref = `xref\n0 ${highestId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= highestId; id += 1) xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${highestId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(ascii(xref));
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const document = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) { document.set(chunk, offset); offset += chunk.length; }
  return new Blob([document.buffer], { type: "application/pdf" });
}

async function sha256Hex(file: Blob) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function stageOriginalReceiptSources(canonical: CanonicalReceipt, sourceFiles: File[]) {
  if (canonical.originalSourceIds?.length === sourceFiles.length) return canonical;
  if (!sourceFiles.length || sourceFiles.length !== canonical.sourceFilenames.length) {
    throw new Error("Die Originalquellen passen nicht eindeutig zur Arbeitsfassung. Bitte Auswahl erneut öffnen.");
  }
  const sourceIds: string[] = [];
  for (let position = 0; position < sourceFiles.length; position += 1) {
    const source = sourceFiles[position];
    const response = await fetch("/api/receipt-sources", {
      method: "POST",
      headers: {
        "Content-Type": source.type || "application/octet-stream",
        "X-Receipt-Original-Filename": encodeURIComponent(source.name),
        "X-Receipt-Source-Label": encodeURIComponent(canonical.sourceFilenames[position]),
        "X-Receipt-Source-Position": String(position),
        "X-Receipt-Source-Sha256": await sha256Hex(source),
      },
      body: source,
    });
    const data = await response.json().catch(() => ({})) as { sourceId?: string; error?: string };
    if (!response.ok || !data.sourceId) throw new Error(data.error ?? `Originalquelle ${position + 1} konnte nicht revisionssicher gespeichert werden.`);
    sourceIds.push(data.sourceId);
  }
  return { ...canonical, originalSourceIds: sourceIds };
}

export async function addOcrTextLayer(canonical: CanonicalReceipt, ocrText: string) {
  const normalized = searchableText(ocrText);
  if (!normalized) throw new Error("Die OCR-Textschicht konnte nicht zuverlässig erzeugt werden. Bitte Dokument erneut prüfen.");
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.load(await canonical.file.arrayBuffer(), { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const chunks = normalized.match(/.{1,180}(?:\s|$)/g) ?? [normalized];
  for (const page of pdf.getPages()) {
    let y = 8;
    for (const chunk of chunks.slice(0, 80)) {
      page.drawText(chunk.trim(), { x: 8, y, size: 1, font, opacity: 0 });
      y += 1.2;
    }
  }
  pdf.setProducer("RG Group SW Scanner");
  pdf.setSubject(canonicalSubject);
  const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  const file = new File([Uint8Array.from(bytes).buffer], canonical.file.name, { type: "application/pdf", lastModified: Date.now() });
  return { ...canonical, file, ocrTextPresent: true };
}

export async function createCanonicalReceipt(files: File[], options: ReceiptScannerOptions = {}): Promise<CanonicalReceipt> {
  const sourceType = validateReceiptSelection(files);
  if (sourceType === "existing_pdf") {
    const rendered = await (options.pdfRenderer ?? renderPdfPages)(files[0]);
    const blob = await buildBlackWhitePdf(rendered.pages);
    const base = files[0].name.replace(/\.pdf$/i, "") || "beleg";
    const file = new File([blob], `${base}-arbeitsfassung.pdf`, { type: "application/pdf", lastModified: Date.now() });
    await validateExistingPdfBytes(new Uint8Array(await file.arrayBuffer()));
    const ocr = chooseOcrInput(files, file);
    return {
      file,
      ocrFile: ocr.file,
      ocrStrategy: ocr.strategy,
      sourceType,
      sourceFilenames: [files[0].name],
      pageCount: rendered.pages.length,
      qualityStatus: rendered.issues.length ? "review_required" : "passed",
      issues: rendered.issues,
      ocrTextPresent: rendered.pages.every((page) => Boolean(searchableText(page.text ?? ""))),
    };
  }
  const pages: Array<{ pixels: Uint8Array; width: number; height: number }> = [];
  const issues: ReceiptScanIssue[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const decoded = await decodeImage(files[index]);
    const corners = detectDocumentCorners(decoded.gray, decoded.width, decoded.height);
    const corrected = perspectiveCorrect(decoded.gray, decoded.width, decoded.height, corners);
    const blackWhite = adaptiveBlackWhite(corrected.gray, corrected.width, corrected.height);
    pages.push({ pixels: enhanceGrayscale(corrected.gray), width: corrected.width, height: corrected.height });
    issues.push(...scanQualityIssues(corrected.gray, blackWhite.pixels, corrected.width, corrected.height, corners.confidence, blackWhite.contrast, index + 1));
  }
  const blob = await buildBlackWhitePdf(pages);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = new File([blob], `beleg-scan-${timestamp}.pdf`, { type: "application/pdf", lastModified: Date.now() });
  validatePdfBytes(new Uint8Array(await file.arrayBuffer()));
  const ocr = chooseOcrInput(files, file);
  return { file, ocrFile: ocr.file, ocrStrategy: ocr.strategy, sourceType, sourceFilenames: files.map((source) => source.name), pageCount: pages.length, qualityStatus: issues.length ? "review_required" : "passed", issues, ocrTextPresent: false };
}
