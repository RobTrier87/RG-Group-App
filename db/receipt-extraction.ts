export type ReceiptExtraction = {
  receiptDate: string | null;
  vendor: string | null;
  grossAmountCents: number | null;
  currency: string;
  status: "complete" | "review";
  possibleMultipleReceipts: boolean;
  documentTitle: string | null;
  documentReference: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  pageNumber: number | null;
  totalPages: number | null;
  continuationOfPrevious: boolean;
  ocrText: string | null;
};

type OpenAIReceiptResponse = {
  output_text?: string;
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  error?: { message?: string };
};

function base64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  return btoa(binary);
}

function resultText(data: OpenAIReceiptResponse) {
  return data.output_text ?? data.output?.flatMap((item) => item.content ?? []).find((item) => item.type === "output_text")?.text ?? "";
}

function firstValue(data: Record<string, unknown>, keys: string[]) {
  for (const key of keys) if (data[key] !== undefined && data[key] !== null) return data[key];
  return null;
}

export function parseReceiptDate(value: unknown) {
  if (typeof value !== "string") return null;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const [, year, month, day] = iso;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (
      Number.isFinite(parsed.getTime())
      && parsed.getUTCFullYear() === Number(year)
      && parsed.getUTCMonth() + 1 === Number(month)
      && parsed.getUTCDate() === Number(day)
    ) return value;
    return null;
  }
  const german = value.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (!german) return null;
  const [, day, month, rawYear] = german;
  const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  const dayNumber = Number(day);
  const monthNumber = Number(month);
  const normalized = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (
    dayNumber < 1
    || monthNumber < 1
    || !Number.isFinite(parsed.getTime())
    || parsed.getUTCFullYear() !== Number(year)
    || parsed.getUTCMonth() + 1 !== monthNumber
    || parsed.getUTCDate() !== dayNumber
  ) return null;
  return normalized;
}

function parseAmountCents(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value * 100);
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[^\d,.-]/g, "").trim();
  if (!cleaned) return null;
  const normalized = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : cleaned.replace(/,/g, "");
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
}

function parsePageNumber(value: unknown) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && /^\d{1,2}$/.test(value.trim()) ? Number(value) : null;
  return Number.isInteger(parsed) && Number(parsed) >= 1 && Number(parsed) <= 25 ? Number(parsed) : null;
}

function boundedText(value: unknown, maximum: number) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maximum) : null;
}

function parseExtraction(raw: string): ReceiptExtraction {
  const review: ReceiptExtraction = { receiptDate: null, vendor: null, grossAmountCents: null, currency: "EUR", status: "review", possibleMultipleReceipts: false, documentTitle: null, documentReference: null, periodStart: null, periodEnd: null, pageNumber: null, totalPages: null, continuationOfPrevious: false, ocrText: null };
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return review;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return review;
  }
  const receiptDate = parseReceiptDate(firstValue(parsed, ["receiptDate", "receipt_date", "invoiceDate", "invoice_date", "date", "datum"]));
  const vendorValue = firstValue(parsed, ["vendor", "issuer", "company", "firma", "business"]);
  const vendor = typeof vendorValue === "string" && vendorValue.trim() ? vendorValue.trim().slice(0, 180) : null;
  const grossAmountCents = parseAmountCents(firstValue(parsed, ["grossAmount", "gross_amount", "totalGross", "total", "gross", "brutto", "amount"]));
  const currencyValue = firstValue(parsed, ["currency", "currencyCode", "waehrung", "währung"]);
  const currency = typeof currencyValue === "string" && /^[A-Z]{3}$/i.test(currencyValue.trim()) ? currencyValue.trim().toUpperCase() : "EUR";
  const possibleMultipleReceipts = firstValue(parsed, ["possibleMultipleReceipts", "possible_multiple_receipts", "multipleReceipts"]) === true;
  const documentTitle = boundedText(firstValue(parsed, ["documentTitle", "document_title", "title"]), 180);
  const documentReference = boundedText(firstValue(parsed, ["documentReference", "document_reference", "invoiceNumber", "caseReference", "reference"]), 120);
  const periodStart = parseReceiptDate(firstValue(parsed, ["periodStart", "period_start", "fromDate", "from_date"]));
  const periodEnd = parseReceiptDate(firstValue(parsed, ["periodEnd", "period_end", "toDate", "to_date"]));
  const pageNumber = parsePageNumber(firstValue(parsed, ["pageNumber", "page_number", "page"]));
  const totalPages = parsePageNumber(firstValue(parsed, ["totalPages", "total_pages", "pageCount"]));
  const continuationOfPrevious = firstValue(parsed, ["continuationOfPrevious", "continuation_of_previous"]) === true;
  const ocrText = boundedText(firstValue(parsed, ["ocrText", "ocr_text", "documentText"]), 12_000);
  return { receiptDate, vendor, grossAmountCents, currency, status: receiptDate && vendor && grossAmountCents !== null ? "complete" : "review", possibleMultipleReceipts, documentTitle, documentReference, periodStart, periodEnd, pageNumber, totalPages, continuationOfPrevious, ocrText };
}

export async function extractReceipt(file: File, apiKey: string | undefined, retry = false): Promise<ReceiptExtraction> {
  const review: ReceiptExtraction = { receiptDate: null, vendor: null, grossAmountCents: null, currency: "EUR", status: "review", possibleMultipleReceipts: false, documentTitle: null, documentReference: null, periodStart: null, periodEnd: null, pageNumber: null, totalPages: null, continuationOfPrevious: false, ocrText: null };
  if (!apiKey || file.size > 8 * 1024 * 1024) {
    console.warn("Receipt extraction skipped", { hasApiKey: Boolean(apiKey), sizeBytes: file.size });
    return review;
  }
  const supportedImage = file.type.startsWith("image/") && !file.type.includes("heic");
  const supportedPdf = file.type === "application/pdf";
  if (!supportedImage && !supportedPdf) return review;

  try {
    const fileData = `data:${file.type};base64,${base64(await file.arrayBuffer())}`;
    const document = supportedPdf
      ? { type: "input_file", filename: file.name, file_data: fileData }
      : { type: "input_image", image_url: fileData, detail: "original" };
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-5.6",
        store: false,
        max_output_tokens: 3000,
        text: {
          format: {
            type: "json_schema",
            name: "receipt_extraction",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                receiptDate: { type: ["string", "null"], description: "Datum auf Rechnung oder Beleg im Format YYYY-MM-DD" },
                vendor: { type: ["string", "null"], description: "Aussteller oder Rechnungsfirma" },
                grossAmount: { type: ["number", "null"], description: "Gesamtbetrag inklusive Umsatzsteuer" },
                currency: { type: "string", description: "Dreistelliger ISO-Währungscode, bei deutschen Euro-Rechnungen EUR" },
                possibleMultipleReceipts: { type: "boolean", description: "Nur true, wenn das Dokument erkennbar mehrere eigenständige Rechnungen oder Belege enthält; mehrere Seiten derselben Rechnung bleiben false" },
                documentTitle: { type: ["string", "null"], description: "Kurzer Dokumenttitel, zum Beispiel Kreditkartenabrechnung oder Gewerbesteuervorauszahlung" },
                documentReference: { type: ["string", "null"], description: "Stabile Rechnungs-, Abrechnungs-, Vertrags- oder Aktenreferenz; nur wenn sichtbar" },
                periodStart: { type: ["string", "null"], description: "Explizit sichtbarer Beginn eines Abrechnungszeitraums im Format YYYY-MM-DD; sonst null" },
                periodEnd: { type: ["string", "null"], description: "Explizit sichtbares Ende eines Abrechnungszeitraums im Format YYYY-MM-DD; sonst null" },
                pageNumber: { type: ["integer", "null"], description: "Explizit sichtbare aktuelle Seitennummer; sonst null" },
                totalPages: { type: ["integer", "null"], description: "Explizit sichtbare Gesamtseitenzahl; sonst null" },
                continuationOfPrevious: { type: "boolean", description: "True nur wenn diese Seite erkennbar die vorherige Seite desselben Dokuments fortsetzt" },
                ocrText: { type: ["string", "null"], description: "Lesbarer Dokumenttext über alle Seiten in natürlicher Reihenfolge, ohne erfundene Inhalte; null nur wenn kein Text zuverlässig lesbar ist" },
              },
              required: ["receiptDate", "vendor", "grossAmount", "currency", "possibleMultipleReceipts", "documentTitle", "documentReference", "periodStart", "periodEnd", "pageNumber", "totalPages", "continuationOfPrevious", "ocrText"],
            },
          },
        },
        input: [{ role: "user", content: [
          { type: "input_text", text: retry ? "Prüfe dieses Dokument ein zweites Mal unabhängig und sehr genau. Gib ausschließlich das vorgegebene JSON zurück. Lies Datum, Aussteller/Firma, Gesamtbetrag, sichtbare Seitenzahl und stabile Referenz. Gib zusätzlich den zuverlässig lesbaren Dokumenttext über alle Seiten in natürlicher Reihenfolge als ocrText zurück; erfinde keine Inhalte." : "Lies dieses Dokument exakt und über alle vorhandenen Seiten aus. Nenne nur Werte, die im Dokument stehen. Die Firma ist der Aussteller, nicht der Rechnungsempfänger. Der Betrag ist immer der Gesamt- oder Bruttobetrag inklusive Umsatzsteuer. Erfasse sichtbare Seitenzahlen und eine stabile Referenz nur, wenn sie wirklich lesbar sind. Gib außerdem den zuverlässig lesbaren Dokumenttext aller Seiten in natürlicher Reihenfolge als ocrText zurück; nichts ergänzen oder erfinden." },
          document,
        ] }],
      }),
    });
    const result = await response.json().catch(() => ({})) as OpenAIReceiptResponse;
    if (!response.ok) {
      console.error("Receipt extraction API error", response.status, result.error?.message);
      return retry ? review : extractReceipt(file, apiKey, true);
    }
    const raw = resultText(result);
    if (!raw) return retry ? review : extractReceipt(file, apiKey, true);
    const extraction = parseExtraction(raw);
    return extraction.status === "complete" || retry ? extraction : extractReceipt(file, apiKey, true);
  } catch (error) {
    console.error("Receipt extraction failed", error instanceof Error ? error.message : String(error));
    return retry ? review : extractReceipt(file, apiKey, true);
  }
}
