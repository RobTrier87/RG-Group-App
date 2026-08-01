"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { addOcrTextLayer, createCanonicalReceipt, isSupportedImageFile, stageOriginalReceiptSources, type CanonicalReceipt } from "./receipt-scanner";
import { BULK_MAX_FILES, BULK_MAX_TOTAL_BYTES, extractReceiptZip, isReceiptArchive, isSupportedBulkDocument, sortBulkReviewItems } from "./receipt-bulk-zip";
import { suggestDocumentGroups } from "./receipt-document-groups";

type Company = "Restaurant" | "Apartments" | "Buchhaltung";
type PaymentMethod = "cash" | "bank_transfer" | "debit_card" | "credit_card";
type ReceiptKind = "business" | "private";
type CandidateStatus = "processing" | "review" | "ready" | "uploading" | "stored" | "failed" | "duplicate";
type DuplicateKind = "none" | "exact" | "possible_semantic" | "within_batch";

type BulkCandidate = {
  id: string;
  position: number;
  sourceFiles: File[];
  sourceFilename: string;
  canonical: CanonicalReceipt | null;
  previewUrl: string | null;
  contentSha256: string;
  company: Company;
  receiptKind: ReceiptKind;
  paymentMethod: PaymentMethod | "";
  receiptDate: string;
  vendor: string;
  grossAmount: string;
  possibleMultipleReceipts: boolean;
  confirmSingleReceipt: boolean;
  duplicateKind: DuplicateKind;
  existingReceiptId: number | null;
  acknowledgePossibleDuplicate: boolean;
  status: CandidateStatus;
  error: string;
  batchId: string;
  idempotencyKey: string;
  receiptUploadId: number | null;
  documentTitle: string | null;
  documentReference: string | null;
  pageNumber: number | null;
  totalPages: number | null;
  continuationOfPrevious: boolean;
  groupingConfidence: "single" | "auto_high" | "manual";
  groupingReason: string;
  reviewWithNext: boolean;
  individualPages: BulkCandidate[];
  selectedForUpload: boolean;
};

type PreparedSource = { file: File; sourceFilename: string; position: number };

const companyLabels: Record<Company, string> = {
  Restaurant: "Robertino’s Vinothek & Tapasbar",
  Apartments: "City Apartments Trier GmbH",
  Buchhaltung: "Buchhaltung / allgemein",
};
const paymentLabels: Record<PaymentMethod, string> = {
  cash: "Barzahlung",
  bank_transfer: "Banküberweisung",
  debit_card: "EC- / Debitkarte",
  credit_card: "Visa / Kreditkarte",
};

function cents(value: string) {
  const normalized = value.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
}

async function sha256(input: Blob | string) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(await input.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safePdfFilename(sourceName: string) {
  const base = sourceName.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "beleg";
  const clean = base.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 150) || "beleg";
  return `${clean}.pdf`;
}

function revokeCandidatePreviews(items: BulkCandidate[]) {
  const urls = new Set<string>();
  const visit = (candidate: BulkCandidate) => {
    if (candidate.previewUrl) urls.add(candidate.previewUrl);
    candidate.individualPages.forEach(visit);
  };
  items.forEach(visit);
  urls.forEach((url) => URL.revokeObjectURL(url));
}

function candidateReady(candidate: BulkCandidate) {
  return Boolean(
    candidate.canonical
    && candidate.canonical.qualityStatus === "passed"
    && candidate.canonical.ocrTextPresent
    && candidate.receiptDate
    && candidate.vendor.trim().length >= 2
    && cents(candidate.grossAmount) !== null
    && candidate.paymentMethod
    && !["exact", "within_batch"].includes(candidate.duplicateKind)
    && (!candidate.possibleMultipleReceipts || candidate.confirmSingleReceipt)
    && (candidate.duplicateKind !== "possible_semantic" || candidate.acknowledgePossibleDuplicate),
  );
}

export function BulkReceiptUpload({ initialCompany, toast, onComplete }: { initialCompany: Company; toast: (message: string) => void; onComplete: () => Promise<void> | void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [status, setStatus] = useState("");
  const [selectionMessages, setSelectionMessages] = useState<string[]>([]);
  const [candidates, setCandidates] = useState<BulkCandidate[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const candidatesRef = useRef<BulkCandidate[]>([]);
  useEffect(() => { candidatesRef.current = candidates; }, [candidates]);
  useEffect(() => () => revokeCandidatePreviews(candidatesRef.current), []);
  const selectedPreview = candidates.find((candidate) => candidate.id === previewId) ?? null;
  const readyCandidates = candidates.filter(candidateReady).filter((candidate) => candidate.selectedForUpload && candidate.status !== "stored" && !candidate.batchId);
  const storedCount = candidates.filter((candidate) => candidate.status === "stored").length;
  const totalReadyCents = readyCandidates.reduce((sum, candidate) => sum + (cents(candidate.grossAmount) ?? 0), 0);
  const sortedCandidates = useMemo(() => sortBulkReviewItems(candidates), [candidates]);

  const replaceCandidate = (id: string, patch: Partial<BulkCandidate>) => {
    setCandidates((current) => current.map((candidate) => candidate.id === id ? { ...candidate, ...patch } : candidate));
  };

  const clear = () => {
    revokeCandidatePreviews(candidatesRef.current);
    setCandidates([]); setSelectionMessages([]); setStatus(""); setProgress({ current: 0, total: 0 }); setPreviewId(null);
    if (input.current) input.current.value = "";
  };

  const extractionRequest = async (canonical: CanonicalReceipt, company: Company) => {
    const params = new URLSearchParams({ action: "extract_source", company, stream: "account_card", paymentMethod: "debit_card", receiptKind: "business" });
    const ocrFile = canonical.ocrFile;
    const response = await fetch(`/api/receipts?${params}`, {
      method: "POST",
      headers: {
        "Content-Type": ocrFile.type || "application/octet-stream",
        "X-Receipt-Filename": encodeURIComponent(ocrFile.name),
        "X-Receipt-Ocr-Strategy": canonical.ocrStrategy,
      },
      body: ocrFile,
    });
    const data = await response.json().catch(() => ({})) as { extraction?: {
      receiptDate: string | null;
      vendor: string | null;
      grossAmountCents: number | null;
      possibleMultipleReceipts?: boolean;
      documentTitle?: string | null;
      documentReference?: string | null;
      pageNumber?: number | null;
      totalPages?: number | null;
      continuationOfPrevious?: boolean;
      ocrText?: string | null;
    }; error?: string };
    if (!response.ok) throw new Error(data.error ?? `Auslesung fehlgeschlagen (Servercode ${response.status}).`);
    return data.extraction;
  };

  const canonicalizeCandidateGroup = async (
    candidatesToGroup: BulkCandidate[],
    groupingConfidence: "auto_high" | "manual",
    groupingReason: string,
    reviewWithNext: boolean,
  ) => {
    const individualPages = candidatesToGroup.flatMap((candidate) => candidate.individualPages.length ? candidate.individualPages : [candidate]);
    const sourceFiles = individualPages.flatMap((candidate) => candidate.sourceFiles);
    const sourceNames = individualPages.flatMap((candidate) => candidate.canonical?.sourceFilenames ?? [candidate.sourceFilename]);
    if (sourceFiles.length < 2 || sourceFiles.length > 25 || sourceFiles.some((file) => !isSupportedImageFile(file))) {
      throw new Error("Nur zwei bis 25 Bildseiten können sicher zu einem Dokument zusammengeführt werden.");
    }
    let canonical = await createCanonicalReceipt(sourceFiles);
    canonical = {
      ...canonical,
      sourceFilenames: sourceNames,
      file: new File([await canonical.file.arrayBuffer()], safePdfFilename(`${sourceNames[0]}-mehrseitig`), { type: "application/pdf", lastModified: canonical.file.lastModified }),
    };
    const extraction = await extractionRequest(canonical, individualPages[0].company);
    if (!canonical.ocrTextPresent && extraction?.ocrText) canonical = await addOcrTextLayer(canonical, extraction.ocrText);
    const grouped: BulkCandidate = {
      id: crypto.randomUUID(),
      position: Math.min(...individualPages.map((candidate) => candidate.position)),
      sourceFiles,
      sourceFilename: `${sourceNames.length} Seiten · ${sourceNames.join(" · ")}`,
      canonical,
      previewUrl: URL.createObjectURL(canonical.file),
      contentSha256: await sha256(canonical.file),
      company: individualPages[0].company,
      receiptKind: "business",
      paymentMethod: "",
      receiptDate: extraction?.receiptDate ?? "",
      vendor: extraction?.vendor ?? "",
      grossAmount: extraction?.grossAmountCents == null ? "" : (extraction.grossAmountCents / 100).toFixed(2).replace(".", ","),
      possibleMultipleReceipts: extraction?.possibleMultipleReceipts === true,
      confirmSingleReceipt: false,
      duplicateKind: "none",
      existingReceiptId: null,
      acknowledgePossibleDuplicate: false,
      status: "review",
      error: canonical.issues.map((issue) => issue.message).join(" "),
      batchId: "",
      idempotencyKey: "",
      receiptUploadId: null,
      documentTitle: extraction?.documentTitle ?? null,
      documentReference: extraction?.documentReference ?? null,
      pageNumber: extraction?.pageNumber ?? null,
      totalPages: extraction?.totalPages ?? null,
      continuationOfPrevious: extraction?.continuationOfPrevious === true,
      groupingConfidence,
      groupingReason,
      reviewWithNext,
      individualPages,
      selectedForUpload: true,
    };
    grouped.status = candidateReady(grouped) ? "ready" : "review";
    return grouped;
  };

  const preflight = async (items: BulkCandidate[]) => {
    const eligible = items.filter((candidate) => candidate.canonical && candidate.contentSha256);
    if (!eligible.length) return;
    const response = await fetch("/api/receipt-bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preflight", items: eligible.map((candidate) => ({
        id: candidate.id,
        contentSha256: candidate.contentSha256,
        company: candidate.company,
        receiptDate: candidate.receiptDate || null,
        vendor: candidate.vendor.trim() || null,
        grossAmountCents: cents(candidate.grossAmount),
      })) }),
    });
    const data = await response.json().catch(() => ({})) as { results?: Array<{ id: string; duplicateKind: DuplicateKind; existingReceiptId: number | null }>; error?: string };
    if (!response.ok) throw new Error(data.error ?? "Dublettenprüfung fehlgeschlagen.");
    const checks = new Map((data.results ?? []).map((result) => [result.id, result]));
    setCandidates((current) => current.map((candidate) => {
      const check = checks.get(candidate.id);
      if (!check) return candidate;
      const duplicate = check.duplicateKind === "exact" || check.duplicateKind === "within_batch";
      return { ...candidate, duplicateKind: check.duplicateKind, existingReceiptId: check.existingReceiptId, status: duplicate ? "duplicate" : candidateReady({ ...candidate, duplicateKind: check.duplicateKind }) ? "ready" : "review" };
    }));
  };

  const prepareSelection = async (selected: File[]) => {
    if (!selected.length || busy) return;
    clear(); setBusy(true); setStatus("Auswahl wird sicher geprüft …");
    const prepared: PreparedSource[] = [];
    const messages: string[] = [];
    let position = 0;
    let totalBytes = 0;
    for (const file of selected) {
      if (isReceiptArchive(file)) {
        try {
          const archive = await extractReceiptZip(file);
          messages.push(...archive.warnings.map((warning) => `${file.name}: ${warning}`));
          for (const entry of archive.entries) {
            prepared.push({ file: entry.file, sourceFilename: `${file.name}/${entry.archivePath}`, position: position++ });
            totalBytes += entry.file.size;
          }
        } catch (error) {
          messages.push(`${file.name}: ${error instanceof Error ? error.message : "ZIP wurde abgelehnt."}`);
        }
      } else if (isSupportedBulkDocument(file)) {
        prepared.push({ file, sourceFilename: file.name, position: position++ });
        totalBytes += file.size;
      } else {
        messages.push(`${file.name}: Typ unbekannt, leer oder größer als 25 MB – nicht verarbeitet.`);
      }
    }
    if (prepared.length > BULK_MAX_FILES) {
      setSelectionMessages([...messages, `Auswahl enthält ${prepared.length} Belege; erlaubt sind höchstens ${BULK_MAX_FILES}. Es wurde nichts vorbereitet.`]);
      setBusy(false); setStatus(""); return;
    }
    if (totalBytes > BULK_MAX_TOTAL_BYTES) {
      setSelectionMessages([...messages, "Die entpackte Auswahl ist größer als 250 MB. Es wurde nichts vorbereitet."]);
      setBusy(false); setStatus(""); return;
    }
    if (!prepared.length) {
      setSelectionMessages(messages.length ? messages : ["Keine unterstützten Belege gefunden."]);
      setBusy(false); setStatus(""); return;
    }
    const initial = prepared.map<BulkCandidate>((source) => ({
      id: crypto.randomUUID(), position: source.position, sourceFiles: [source.file], sourceFilename: source.sourceFilename,
      canonical: null, previewUrl: null, contentSha256: "", company: initialCompany === "Buchhaltung" ? "Restaurant" : initialCompany,
      receiptKind: "business", paymentMethod: "", receiptDate: "", vendor: "", grossAmount: "",
      possibleMultipleReceipts: false, confirmSingleReceipt: false, duplicateKind: "none", existingReceiptId: null,
      acknowledgePossibleDuplicate: false, status: "processing", error: "", batchId: "", idempotencyKey: "", receiptUploadId: null,
      documentTitle: null, documentReference: null, pageNumber: null, totalPages: null, continuationOfPrevious: false,
      groupingConfidence: "single", groupingReason: "Einzelnes Dokument", reviewWithNext: false, individualPages: [],
      selectedForUpload: true,
    }));
    setCandidates(initial); setSelectionMessages(messages); setProgress({ current: 0, total: initial.length });
    const completed: BulkCandidate[] = [];
    for (let index = 0; index < initial.length; index += 1) {
      const source = prepared[index];
      const base = initial[index];
      setStatus(`Beleg ${index + 1} von ${initial.length}: kanonisches PDF und OCR-Prüfdaten werden vorbereitet …`);
      try {
        let canonical = await createCanonicalReceipt([source.file]);
        canonical = { ...canonical, sourceFilenames: [source.sourceFilename] };
        if (canonical.sourceType === "scanned_images") {
          canonical = { ...canonical, file: new File([await canonical.file.arrayBuffer()], safePdfFilename(source.sourceFilename), { type: "application/pdf", lastModified: canonical.file.lastModified }) };
        }
        const extraction = await extractionRequest(canonical, base.company);
        if (!canonical.ocrTextPresent && extraction?.ocrText) canonical = await addOcrTextLayer(canonical, extraction.ocrText);
        const contentSha256 = await sha256(canonical.file);
        const previewUrl = URL.createObjectURL(canonical.file);
        let next: BulkCandidate = { ...base, canonical, contentSha256, previewUrl, status: "review", error: canonical.issues.map((issue) => issue.message).join(" ") };
        if (extraction) {
          next = {
            ...next,
            receiptDate: extraction?.receiptDate ?? "",
            vendor: extraction?.vendor ?? "",
            grossAmount: extraction?.grossAmountCents == null ? "" : (extraction.grossAmountCents / 100).toFixed(2).replace(".", ","),
            possibleMultipleReceipts: extraction?.possibleMultipleReceipts === true,
            documentTitle: extraction?.documentTitle ?? null,
            documentReference: extraction?.documentReference ?? null,
            pageNumber: extraction?.pageNumber ?? null,
            totalPages: extraction?.totalPages ?? null,
            continuationOfPrevious: extraction?.continuationOfPrevious === true,
          };
          next.status = candidateReady(next) ? "ready" : "review";
        }
        completed.push(next); replaceCandidate(base.id, next);
      } catch (error) {
        const failed = { ...base, status: "failed" as const, error: error instanceof Error ? error.message : "Beleg konnte nicht vorbereitet werden." };
        completed.push(failed); replaceCandidate(base.id, failed);
      }
      setProgress({ current: index + 1, total: initial.length });
    }
    const groupSuggestions = suggestDocumentGroups(completed.map((candidate) => ({
      value: candidate,
      position: candidate.position,
      filename: candidate.sourceFilename,
      image: candidate.sourceFiles.length === 1 && isSupportedImageFile(candidate.sourceFiles[0]),
      signal: {
        vendor: candidate.vendor || null,
        documentDate: candidate.receiptDate || null,
        documentTitle: candidate.documentTitle,
        documentReference: candidate.documentReference,
        pageNumber: candidate.pageNumber,
        totalPages: candidate.totalPages,
        continuationOfPrevious: candidate.continuationOfPrevious,
      },
    })));
    const groupedCandidates: BulkCandidate[] = [];
    for (const suggestion of groupSuggestions) {
      const pages = suggestion.sources.map((source) => source.value);
      if (pages.length === 1) {
        groupedCandidates.push({
          ...pages[0],
          reviewWithNext: suggestion.reviewWithNext,
          groupingReason: suggestion.reviewWithNext ? "Dokumentmerkmale passen teilweise; Zusammengehörigkeit bitte ausnahmsweise prüfen." : "Einzelnes Dokument",
        });
        continue;
      }
      try {
        setStatus(`${pages.length} zusammengehörige Seiten werden automatisch als ein Dokument aufgebaut und vollständig ausgelesen …`);
        groupedCandidates.push(await canonicalizeCandidateGroup(pages, "auto_high", suggestion.reason, suggestion.reviewWithNext));
      } catch (error) {
        messages.push(`${pages.map((page) => page.sourceFilename).join(" + ")}: automatische Gruppierung wurde sicher abgebrochen (${error instanceof Error ? error.message : "unbekannter Fehler"}).`);
        groupedCandidates.push(...pages.map((page, index) => ({ ...page, reviewWithNext: index < pages.length - 1, groupingReason: "Automatische Gruppierung abgebrochen; bitte Seiten prüfen." })));
      }
    }
    const reviewCandidates = sortBulkReviewItems(groupedCandidates);
    setCandidates(reviewCandidates);
    setSelectionMessages(messages);
    try {
      await preflight(reviewCandidates);
      setStatus("Persistenzfreie Prüfliste fertig. Bitte jeden Beleg kontrollieren; gespeichert wurde noch nichts.");
    } catch (error) {
      setStatus(error instanceof Error ? `${error.message} Gespeichert wurde nichts.` : "Prüfliste konnte nicht abgeschlossen werden.");
    } finally {
      setBusy(false);
    }
  };

  const patchField = (id: string, patch: Partial<BulkCandidate>) => {
    setCandidates((current) => current.map((candidate) => candidate.id === id ? { ...candidate, ...patch, status: candidate.status === "stored" ? "stored" : "review" } : candidate));
  };

  const uploadCandidate = async (candidate: BulkCandidate, activeBatchId: string) => {
    if (!candidate.canonical || !candidate.paymentMethod || !candidate.idempotencyKey) return;
    replaceCandidate(candidate.id, { status: "uploading", error: "" });
    const amount = cents(candidate.grossAmount);
    const stream = candidate.receiptKind === "private" ? "general" : candidate.paymentMethod === "cash" ? "cash_expense" : "account_card";
    const params = new URLSearchParams({
      action: "save", company: candidate.company, stream, paymentMethod: candidate.paymentMethod, receiptKind: candidate.receiptKind,
      receiptDate: candidate.receiptDate, vendor: candidate.vendor.trim(), grossAmountCents: String(amount),
    });
    try {
      const stagedCanonical = await stageOriginalReceiptSources(candidate.canonical, candidate.sourceFiles);
      replaceCandidate(candidate.id, { canonical: stagedCanonical });
      const response = await fetch(`/api/receipts?${params}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/pdf",
          "X-Receipt-Filename": encodeURIComponent(stagedCanonical.file.name),
          "X-Receipt-Source-Type": stagedCanonical.sourceType,
          "X-Receipt-Source-Filenames": encodeURIComponent(stagedCanonical.sourceFilenames.join("\n").slice(0, 1400)),
          "X-Receipt-Page-Count": String(stagedCanonical.pageCount),
          "X-Receipt-Quality-Status": stagedCanonical.qualityStatus,
          "X-Receipt-Original-Source-Ids": stagedCanonical.originalSourceIds?.join(",") ?? "",
          "X-Receipt-Bulk-Batch-Id": activeBatchId,
          "X-Receipt-Bulk-Item-Id": candidate.id,
          "X-Receipt-Idempotency-Key": candidate.idempotencyKey,
        },
        body: stagedCanonical.file,
      });
      const data = await response.json().catch(() => ({})) as { record?: { id: number }; error?: string };
      if (!response.ok) throw new Error(data.error ?? `Upload fehlgeschlagen (Servercode ${response.status}).`);
      replaceCandidate(candidate.id, { status: "stored", receiptUploadId: data.record?.id ?? null, error: "", sourceFiles: [], individualPages: [], selectedForUpload: false });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload fehlgeschlagen.";
      replaceCandidate(candidate.id, { status: /bereits als Beleg|Dublette/i.test(message) ? "duplicate" : "failed", error: message });
      return false;
    }
  };

  const confirmAndUpload = async () => {
    if (busy || !readyCandidates.length) return;
    const activeBatchId = crypto.randomUUID();
    const prepared = await Promise.all(readyCandidates.map(async (candidate) => ({
      ...candidate,
      idempotencyKey: candidate.idempotencyKey || await sha256(`${activeBatchId}:${candidate.id}:${candidate.contentSha256}`),
    })));
    const sum = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(totalReadyCents / 100);
    if (!window.confirm(`${prepared.length} geprüfte Belege mit insgesamt ${sum} verbindlich als Batch bestätigen und hochladen?\n\nFehlerhafte Positionen bleiben einzeln sichtbar und sicher wiederholbar. Es wird nichts gebucht.`)) return;
    setBusy(true); setStatus("Batch wird verbindlich reserviert; noch ist kein Beleg gespeichert …");
    const patched = new Map(prepared.map((candidate) => [candidate.id, candidate.idempotencyKey]));
    setCandidates((current) => current.map((candidate) => patched.has(candidate.id) ? { ...candidate, batchId: activeBatchId, idempotencyKey: patched.get(candidate.id) ?? "" } : candidate));
    try {
      const response = await fetch("/api/receipt-bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm", batchId: activeBatchId, items: prepared.map((candidate, index) => ({
          id: candidate.id, position: index, idempotencyKey: candidate.idempotencyKey, sourceFilename: candidate.sourceFilename,
          canonicalFilename: candidate.canonical?.file.name, contentSha256: candidate.contentSha256, company: candidate.company,
          receiptKind: candidate.receiptKind, paymentMethod: candidate.paymentMethod, receiptDate: candidate.receiptDate,
          vendor: candidate.vendor.trim(), grossAmountCents: cents(candidate.grossAmount), canonicalSourceType: candidate.canonical?.sourceType,
          sourceFilenames: candidate.canonical?.sourceFilenames, canonicalPageCount: candidate.canonical?.pageCount,
          scanQualityStatus: candidate.canonical?.qualityStatus, possibleMultipleReceipts: candidate.possibleMultipleReceipts,
          confirmSingleReceipt: candidate.confirmSingleReceipt, acknowledgePossibleDuplicate: candidate.acknowledgePossibleDuplicate,
        })) }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Batch konnte nicht bestätigt werden.");
      let successes = 0;
      for (let index = 0; index < prepared.length; index += 1) {
        setProgress({ current: index, total: prepared.length });
        setStatus(`Bestätigter Batch: Beleg ${index + 1} von ${prepared.length} wird sicher gespeichert …`);
        if (await uploadCandidate(prepared[index], activeBatchId)) successes += 1;
        setProgress({ current: index + 1, total: prepared.length });
      }
      setStatus(`${successes} von ${prepared.length} Belegen gespeichert. Fehler oder Dubletten bleiben einzeln sichtbar und können nicht verloren gehen.`);
      if (successes) { toast(`${successes} Belege aus dem bestätigten Batch gespeichert.`); await onComplete(); }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Batch konnte nicht sicher verarbeitet werden.");
    } finally {
      setBusy(false);
    }
  };

  const retryCandidate = async (candidate: BulkCandidate) => {
    if (!candidate.batchId || busy || !candidateReady(candidate)) return;
    setBusy(true); setStatus(`„${candidate.sourceFilename}“ wird mit derselben Idempotenz-ID erneut versucht …`);
    const ok = await uploadCandidate(candidate, candidate.batchId);
    setStatus(ok ? "Wiederaufnahme erfolgreich; es wurde kein zweiter Beleg erzeugt." : "Wiederaufnahme fehlgeschlagen; die Position bleibt sichtbar.");
    if (ok) await onComplete();
    setBusy(false);
  };

  const splitCandidate = async (candidate: BulkCandidate) => {
    if (busy || candidate.status === "stored" || candidate.individualPages.length < 2) return;
    setBusy(true); setPreviewId(null); setStatus("Mehrseitiges Dokument wird in die geprüften Einzelseiten zurückgeführt …");
    if (candidate.previewUrl) URL.revokeObjectURL(candidate.previewUrl);
    const pages = candidate.individualPages.map((page, index) => ({
      ...page,
      groupingConfidence: "single" as const,
      groupingReason: "Vom Administrator getrennt; Zusammenführung bleibt optional prüfbar.",
      reviewWithNext: index < candidate.individualPages.length - 1,
      individualPages: [],
      status: "review" as const,
    }));
    const updated = sortBulkReviewItems(candidates.filter((item) => item.id !== candidate.id).concat(pages));
    setCandidates(updated);
    try {
      await preflight(updated);
      setStatus("Seiten getrennt. Bitte jede Dokumentposition erneut prüfen.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Getrennte Seiten konnten nicht erneut geprüft werden.");
    } finally {
      setBusy(false);
    }
  };

  const mergeCandidateWithNext = async (candidate: BulkCandidate) => {
    if (busy || candidate.status === "stored") return;
    const ordered = [...candidates].sort((left, right) => left.position - right.position);
    const index = ordered.findIndex((item) => item.id === candidate.id);
    const next = index >= 0 ? ordered[index + 1] : null;
    if (!next || next.status === "stored") return;
    setBusy(true); setStatus("Die ausgewählten Seiten werden in Auswahlreihenfolge zu einer kontrastschonenden Graustufen-PDF zusammengeführt …");
    try {
      const grouped = await canonicalizeCandidateGroup([candidate, next], "manual", "Vom Administrator nach Prüfung zusammengeführt.", next.reviewWithNext);
      const updated = sortBulkReviewItems(candidates.filter((item) => item.id !== candidate.id && item.id !== next.id).concat(grouped));
      setCandidates(updated);
      await preflight(updated);
      setStatus("Seiten zusammengeführt und vollständig neu ausgelesen. Bitte Prüfdaten und PDF kontrollieren.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Seiten konnten nicht sicher zusammengeführt werden.");
    } finally {
      setBusy(false);
    }
  };

  return <article className="card bulk-upload-card">
    <div className="bulk-heading"><div><small>Nur Administratoren</small><h2>Beleg oder Belege hochladen</h2><p>Mehrere Dateien oder ein geprüftes ZIP auswählen. Eine Datei bleibt genau ein Beleg; gespeichert wird erst nach der Batch-Prüfung.</p></div><button className="outline" onClick={() => { setOpen((value) => !value); if (open) clear(); }}>{open ? "Schließen" : "Massenupload öffnen"}</button></div>
    {open ? <>
      <input ref={input} className="file-input" type="file" multiple accept="application/pdf,application/zip,.pdf,.zip,.jpg,.jpeg,.png,.heic,.heif,.webp,image/jpeg,image/png,image/heic,image/heif,image/webp" onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void prepareSelection(files); }}/>
      <div className={`bulk-dropzone ${dragging ? "dragging" : ""}`} role="button" tabIndex={0} aria-label="Belege oder ZIP auswählen" onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") input.current?.click(); }} onDragEnter={(event) => { event.preventDefault(); setDragging(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void prepareSelection(Array.from(event.dataTransfer.files)); }} onClick={() => input.current?.click()}>
        <b>Dateien oder ZIP hier ablegen</b><span>PDF, JPG/JPEG, PNG, HEIC/HEIF, WebP · maximal {BULK_MAX_FILES} Belege</span><button type="button" disabled={busy}>Dateien auswählen</button>
      </div>
      {progress.total ? <div className="bulk-progress"><progress max={progress.total} value={progress.current}/><span>{progress.current} / {progress.total}</span></div> : null}
      {status ? <p className="hint">{status}</p> : null}
      {selectionMessages.length ? <div className="scan-quality-warning"><b>Hinweise zur Auswahl</b>{selectionMessages.map((message, index) => <span key={index}>{message}</span>)}</div> : null}
      {sortedCandidates.length ? <div className="bulk-review-list">{sortedCandidates.map((candidate) => <article className={`bulk-review-item ${candidate.status}`} key={candidate.id}>
        <div className="bulk-item-title"><div><b>{candidate.sourceFilename}</b><small>{candidate.canonical ? `${candidate.canonical.pageCount} Seite${candidate.canonical.pageCount === 1 ? "" : "n"} · ${candidate.canonical.sourceType === "existing_pdf" ? "PDF-Quelle kontrastschonend normalisiert · OCR aus Original" : "hochwertige Graustufen-PDF · OCR aus Original"}` : "Vorbereitung offen"}</small></div><span className="bulk-status">{{ processing: "Wird geprüft", review: "Prüfen", ready: "Bereit", uploading: "Wird gespeichert", stored: "Gespeichert", failed: "Fehler", duplicate: "Dublette" }[candidate.status]}</span></div>
        {candidate.canonical && candidate.canonical.pageCount > 1 && candidate.groupingConfidence !== "single" ? <div className="bulk-grouping-ok"><div><b>{candidate.groupingConfidence === "auto_high" ? `Automatisch als ${candidate.canonical.pageCount}-seitiges Dokument erkannt` : `${candidate.canonical.pageCount} Seiten manuell zusammengeführt`}</b><span>{candidate.groupingReason} Das gemeinsame PDF wurde über alle Seiten ausgelesen.</span></div><button type="button" className="outline" disabled={busy || candidate.status === "stored"} onClick={() => void splitCandidate(candidate)}>Seiten trennen</button></div> : null}
        {candidate.reviewWithNext && candidate.status !== "stored" ? <div className="scan-quality-warning"><b>Zusammengehörigkeit noch unklar</b><span>{candidate.groupingReason} Die App verbindet die Seiten nicht ohne Prüfung.</span><button type="button" className="outline" disabled={busy} onClick={() => void mergeCandidateWithNext(candidate)}>Mit nächster Seite zusammenfassen</button></div> : null}
        {candidate.error ? <p className="bulk-error">{candidate.error}</p> : null}
        {candidate.duplicateKind !== "none" ? <div className="bulk-duplicate"><b>{candidate.duplicateKind === "possible_semantic" ? "Mögliche fachliche Dublette" : "Dubletten-Schutz"}</b><span>{candidate.existingReceiptId ? `Ähnlicher oder identischer Beleg #${candidate.existingReceiptId}.` : "Diese Datei kommt innerhalb des Batches mehrfach vor."}</span>{candidate.duplicateKind === "possible_semantic" ? <label><input type="checkbox" checked={candidate.acknowledgePossibleDuplicate} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { acknowledgePossibleDuplicate: event.target.checked })}/> Trotzdem als eigenständigen Beleg übernehmen</label> : <span>Diese Position wird nicht gespeichert.</span>}</div> : null}
        {candidate.possibleMultipleReceipts ? <div className="bulk-duplicate"><b>Mehrere eigenständige Belege möglich</b><span>Kein automatisches Aufteilen. Bitte PDF öffnen und manuell entscheiden.</span><label><input type="checkbox" checked={candidate.confirmSingleReceipt} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { confirmSingleReceipt: event.target.checked })}/> Geprüft: dieses Dokument als genau einen Beleg übernehmen</label></div> : null}
        {candidate.canonical ? <div className="review-grid bulk-fields"><label>Belegdatum<input type="date" value={candidate.receiptDate} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { receiptDate: event.target.value })}/></label><label>Firma / Lieferant<input value={candidate.vendor} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { vendor: event.target.value })}/></label><label>Brutto EUR<input inputMode="decimal" value={candidate.grossAmount} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { grossAmount: event.target.value })}/></label><label>Unternehmen<select value={candidate.company} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { company: event.target.value as Company })}>{(Object.keys(companyLabels) as Company[]).map((company) => <option value={company} key={company}>{companyLabels[company]}</option>)}</select></label><label>Art<select value={candidate.receiptKind} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { receiptKind: event.target.value as ReceiptKind })}><option value="business">Geschäftlich</option><option value="private">Privat</option></select></label><label>Zahlungsart<select value={candidate.paymentMethod} disabled={busy || candidate.status === "stored"} onChange={(event) => patchField(candidate.id, { paymentMethod: event.target.value as PaymentMethod | "" })}><option value="">Bitte prüfen</option>{(Object.keys(paymentLabels) as PaymentMethod[]).map((method) => <option value={method} key={method}>{paymentLabels[method]}</option>)}</select></label></div> : null}
        <div className="upload-actions">{candidate.status !== "stored" ? <label className="bulk-select"><input type="checkbox" checked={candidate.selectedForUpload} disabled={busy || candidate.status === "duplicate"} onChange={(event) => replaceCandidate(candidate.id, { selectedForUpload: event.target.checked })}/> Für diesen Batch auswählen</label> : null}{candidate.previewUrl ? <button className="outline" disabled={busy} onClick={() => setPreviewId(candidate.id)}>PDF prüfen</button> : null}{candidate.batchId && candidate.status === "failed" ? <button disabled={busy || !candidateReady(candidate)} onClick={() => void retryCandidate(candidate)}>Sicher erneut versuchen</button> : null}{candidate.status === "stored" && candidate.receiptUploadId ? <span className="scan-quality-ok">✓ Beleg #{candidate.receiptUploadId}</span> : null}</div>
      </article>)}</div> : null}
      {candidates.length ? <div className="bulk-footer"><div><b>{readyCandidates.length} vollständig geprüfte, noch unbestätigte Belege</b><span>{storedCount} bereits gespeichert · unbekanntes Datum bleibt als Prüffall am Ende</span><strong>{new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(totalReadyCents / 100)}</strong></div><div className="upload-actions"><button disabled={busy || !readyCandidates.length} onClick={() => void confirmAndUpload()}>{busy ? "Batch wird verarbeitet …" : "Prüfliste bestätigen und hochladen"}</button><button className="outline" disabled={busy} onClick={clear}>Prüfliste verwerfen</button></div></div> : null}
    </> : null}
    {selectedPreview?.previewUrl ? <div className="modal-backdrop receipt-viewer-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) setPreviewId(null); }}><section className="modal receipt-viewer" role="dialog" aria-modal="true" aria-label={`Batch-Vorschau ${selectedPreview.sourceFilename}`}><button className="close" onClick={() => setPreviewId(null)} aria-label="Vorschau schließen">×</button><h2>Persistenzfreie Batch-Vorschau</h2><p><b>{selectedPreview.sourceFilename}</b></p><div className="protected-receipt-preview"><object data={selectedPreview.previewUrl} type="application/pdf" aria-label={`PDF-Vorschau ${selectedPreview.sourceFilename}`}/></div><div className="upload-actions"><button className="outline" onClick={() => setPreviewId(null)}>Schließen</button></div></section></div> : null}
  </article>;
}
