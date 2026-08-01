export type CanonicalReceiptPdf = {
  pageCount: number;
  bytes: Uint8Array;
  workingCopyVersion: "sw-v2";
  ocrTextPresent: boolean;
};

const maxPdfBytes = 25 * 1024 * 1024;
const maxPdfPages = 25;
const canonicalSubject = "RG_GROUP_CANONICAL_SW_PDF_V2_OCR_TEXT";
const canonicalSubjectWithoutText = "RG_GROUP_CANONICAL_SW_PDF_V2_NO_TEXT";

const latin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

export async function validateCanonicalReceiptPdf(input: ArrayBuffer | Uint8Array, filename: string, contentType: string): Promise<CanonicalReceiptPdf> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.byteLength || bytes.byteLength > maxPdfBytes) throw new Error("Das kanonische PDF ist leer oder größer als 25 MB.");
  if (contentType.split(";", 1)[0].trim().toLowerCase() !== "application/pdf" || !filename.toLowerCase().endsWith(".pdf")) {
    throw new Error("Neue Belege dürfen ausschließlich als kanonisches PDF gespeichert werden.");
  }
  const header = latin1(bytes.subarray(0, Math.min(16, bytes.length)));
  const tail = latin1(bytes.subarray(Math.max(0, bytes.length - 4096)));
  if (!header.startsWith("%PDF-")) throw new Error("Die Datei hat keinen gültigen PDF-Kopf.");
  if (!tail.includes("%%EOF")) throw new Error("Das PDF ist unvollständig und hat kein gültiges Dateiende.");
  const documentText = latin1(bytes);
  if (/\/Encrypt\b|\/JavaScript\b|\/JS\b|\/Launch\b|\/EmbeddedFile\b|\/RichMedia\b/i.test(documentText)) {
    throw new Error("Das PDF enthält aktive, verschlüsselte oder eingebettete Inhalte und wurde nicht gespeichert.");
  }
  let pageCount = 0;
  let subject = "";
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false, throwOnInvalidObject: true });
    pageCount = pdf.getPageCount();
    subject = pdf.getSubject() ?? "";
    const parsedStructure = pdf.context.enumerateIndirectObjects().map(([, object]) => object.toString().slice(0, 4096)).join("\n");
    if (/\/JavaScript\b|\/JS\b|\/Launch\b|\/EmbeddedFile\b|\/RichMedia\b|\/OpenAction\b|\/AA\b/i.test(parsedStructure)) {
      throw new Error("ACTIVE_PDF_CONTENT");
    }
  } catch {
    throw new Error("Das PDF ist beschädigt, verschlüsselt oder strukturell ungültig.");
  }
  if (!pageCount || pageCount > maxPdfPages) throw new Error("Das PDF enthält keine gültige oder zu viele Belegseiten.");
  if (![canonicalSubject, canonicalSubjectWithoutText].includes(subject)) {
    throw new Error("Das PDF ist keine bestätigte Schwarz-Weiß-Arbeitsfassung der aktuellen Scannerstrecke.");
  }
  return { pageCount, bytes, workingCopyVersion: "sw-v2", ocrTextPresent: subject === canonicalSubject };
}
import { PDFDocument } from "pdf-lib";
