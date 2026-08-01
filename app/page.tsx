"use client";

import { useEffect, useRef, useState } from "react";
import { addOcrTextLayer, createCanonicalReceipt, stageOriginalReceiptSources, type CanonicalReceipt } from "./receipt-scanner";
import { BulkReceiptUpload } from "./bulk-receipt-upload";

type Company = "Restaurant" | "Apartments" | "Buchhaltung";
type AccountingCompany = Company | "Patisserie";
type ReceiptStream = "general" | "cash_expense" | "account_card";
type NewReceiptPaymentMethod = "cash" | "bank_transfer" | "debit_card" | "credit_card";
type ReceiptKind = "business" | "private";
type ReceiptPaymentMethod = NewReceiptPaymentMethod | "unassigned" | "bank_account" | "ec_card" | "visa" | "other_card";
type AssistantScope = "RG Group" | Company;
type WeatherInfo = { icon: string; temperature: string; status: string; note: string; live: boolean };
type AssistantAttachment = { name: string; type: string; sizeBytes: number };
type AssistantHistoryMessage = { id?: number; author: "chef" | "assistant" | "system"; body: string; createdAt?: string; attachment?: AssistantAttachment };
type AssistantSource = { title: string; url: string };
type AssistantChatMessage = { id?: number; author: AssistantHistoryMessage["author"]; body: string; attachment?: AssistantAttachment; sources?: AssistantSource[]; pending?: boolean };
type PendingAssistantAction = { action: Record<string, unknown>; summary: string; scope: AssistantScope; liveCallId?: string };
type AuthenticatedUser = { username: string; displayName: string; role: string; businessUnit: "Restaurant" | "Apartments" | null; mustChangePassword?: boolean };
type IntegrationConnection = { status: string; accountLabel?: string | null; lastSyncedAt?: string | null; lastError?: string | null; retryNotBefore?: string | null; configured: boolean };
type LodgifyBooking = { id: string; propertyName: string | null; guestName: string | null; checkIn: string | null; checkOut: string | null; status: string | null; totalAmountCents: number | null; currency: string; updatedAt: string; syncedAt: string };
type AccountingImportSource = "undecided" | "dropbox" | "getmyinvoices";
type IntegrationStatus = { dropbox: IntegrationConnection; getMyInvoices: IntegrationConnection; lodgify: IntegrationConnection; accountingImportSource: AccountingImportSource; lodgifyBookings?: LodgifyBooking[] };
type MonthlyBusinessSummary = { incomeCents: number | null; expenseCents: number; balanceCents: number | null; receiptCount: number; closureCount: number; incomeSource: { label: string; available: boolean; status: string; lastSyncedAt: string | null; lastError: string | null } };
type MonthlyReceipt = { id: number; business: "Apartments" | "Restaurant"; receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; currency: string; paymentMethod: string; filename: string };
type AccountingMonthlySource = { id: number; sourceKind: "pos_location_archive" | "sumup_sales_report" | "sumup_account_csv"; filename: string; status: string; recordCount: number | null; auxiliaryCount: number | null; grossCents: number | null; tipsCents: number | null; cashCents: number | null; cardCents: number | null; externalCents: number | null; voucherCents: number | null; creditCents: number | null; debitCents: number | null; payoutCents: number | null; openingBalanceCents: number | null; closingBalanceCents: number | null; reconciliationDifferenceCents: number | null; note: string | null; importedAt: string | null };
type MonthlySummary = { month: string; businesses: { Apartments: MonthlyBusinessSummary; Restaurant: MonthlyBusinessSummary }; receipts: MonthlyReceipt[]; accountingSources: AccountingMonthlySource[]; receiptMatchingStatus: "waiting_for_complete_receipts" | "not_available" };
type DropboxDocumentInboxRow = { id: number; filename: string; sourcePath: string; modifiedAt: string | null; receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; currency: string; extractionStatus: string; company: "Patisserie" | "Restaurant" | null; assignmentStatus: string; assignmentReason: string | null; receiptUploadId: number | null; importedAt: string | null };
type GetMyInvoicesAttachmentRow = { id: number; filename: string; contentType: string | null; sizeBytes: number };
type GetMyInvoicesDocumentInboxRow = { id: number; externalDocumentId: string; externalCompanyName: string | null; documentType: string | null; filename: string; storageKey: string | null; receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; currency: string; extractionStatus: string; company: "Patisserie" | "Restaurant" | "Apartments" | null; assignmentStatus: string; assignmentReason: string | null; recipientName: string | null; customerReference: string | null; contractReference: string | null; recipientAddress: string | null; recipientVatId: string | null; matchedRuleId: number | null; receiptUploadId: number | null; attachmentCount: number; attachmentsImported: number; attachments: GetMyInvoicesAttachmentRow[]; importedAt: string | null; createdAt: string };
type GetMyInvoicesImportProgress = { status: string; currentPage: number; maxPages: number | null; totalDocuments: number | null; processedDocuments: number; importedDocuments: number; importedAttachments: number; duplicateDocuments: number; reviewDocuments: number; retryNotBefore: string | null; lastError: string | null; completedAt: string | null };
type GetMyInvoicesCounts = { total: number; reviewRequired: number; confirmationRequired: number; duplicates: number; patisserie: number; restaurant: number; apartments: number; attachmentsImported: number; attachmentsExpected: number };
type CompanyAssignmentRuleRow = { id: number; company: "Patisserie" | "Restaurant" | "Apartments"; supplierRaw: string; recipientRaw: string | null; customerReferenceRaw: string | null; contractReferenceRaw: string | null; recipientAddressRaw: string | null; recipientVatIdRaw: string | null; status: string; confidenceBasis: string; sourceProvider: string; sourceDocumentId: string | null; sourceFilename: string | null; confirmedByName: string; confirmedAt: string; lastMatchedAt: string | null; matchCount: number };

type ReceiptPreviewTarget = { id: number; filename: string };

function ReceiptPreviewModal({ target, onClose }: { target: ReceiptPreviewTarget | null; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [contentType, setContentType] = useState("application/pdf");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    let objectUrl = "";
    setUrl(null); setError("");
    void fetch(`/api/receipt-file?id=${target.id}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(body.error ?? "Die geschützte Belegdatei konnte nicht geöffnet werden.");
        }
        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        setContentType(blob.type || "application/pdf");
        setUrl(objectUrl);
      })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Die Datei ist nicht verfügbar."); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [target]);
  if (!target) return null;
  return <div className="modal-backdrop receipt-viewer-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}><section className="modal receipt-viewer" role="dialog" aria-modal="true" aria-label={`Belegvorschau ${target.filename}`}><button className="close" aria-label="Vorschau schließen" onClick={onClose}>×</button><h2>Geschützte Belegvorschau</h2><p><b>{target.filename}</b></p>{error ? <p className="callout">{error}</p> : url ? <div className="protected-receipt-preview">{contentType === "application/pdf" ? <object data={url} type="application/pdf" aria-label={`Beleg ${target.filename}`}/> : <img src={url} alt={`Beleg ${target.filename}`}/>}</div> : <p className="hint">Datei wird geschützt geladen …</p>}<div className="upload-actions">{url ? <a className="button-link" href={url} download={target.filename}>Optional herunterladen</a> : null}<button className="outline" onClick={onClose}>Schließen</button></div><p className="hint">Die Datei wird authentifiziert über ihre Beleg-ID geladen; es gibt keine öffentliche Speicher-URL.</p></section></div>;
}

type AccountDocumentPreviewTarget = { id: string; company: "Restaurant" | "Apartments"; filename: string };

function AccountDocumentPreviewModal({ target, onClose }: { target: AccountDocumentPreviewTarget | null; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    let objectUrl = "";
    setUrl(null); setError("");
    void fetch(`/api/accounting/account-card/file?id=${encodeURIComponent(target.id)}&company=${encodeURIComponent(target.company)}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(body.error ?? "Die geschützte Konto- oder Kartenunterlage konnte nicht geöffnet werden.");
        }
        objectUrl = URL.createObjectURL(await response.blob());
        setUrl(objectUrl);
      })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Die Datei ist nicht verfügbar."); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [target]);
  if (!target) return null;
  return <div className="modal-backdrop receipt-viewer-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}><section className="modal receipt-viewer" role="dialog" aria-modal="true" aria-label={`Dokumentvorschau ${target.filename}`}><button className="close" aria-label="Vorschau schließen" onClick={onClose}>×</button><h2>Geschützte Dokumentvorschau</h2><p><b>{target.filename}</b></p>{error ? <p className="callout">{error}</p> : url ? <div className="protected-receipt-preview"><object data={url} type="application/pdf" aria-label={`Dokument ${target.filename}`}/></div> : <p className="hint">Datei wird geschützt geladen …</p>}<div className="upload-actions">{url ? <a className="button-link" href={url} download={target.filename}>Optional herunterladen</a> : null}<button className="outline" onClick={onClose}>Schließen</button></div><p className="hint">Die Arbeitsfassung wird authentifiziert über Dokument-ID und Firma geladen; es gibt keine öffentliche Speicher-URL.</p></section></div>;
}

const weatherFallback: WeatherInfo = { icon: "☀", temperature: "—", status: "Wetter wird geladen", note: "Einen Moment, ich rufe das aktuelle Wetter für Trier ab.", live: false };
const weatherFromCode = (code: number, temperature: number): WeatherInfo => {
  if (code === 0) return { icon: "☀", temperature: `${Math.round(temperature)} °C`, status: "Sonnig", note: "Ein schöner Tag – viel Erfolg für dich und dein Team.", live: true };
  if ([1, 2].includes(code)) return { icon: "⛅", temperature: `${Math.round(temperature)} °C`, status: "Leicht bewölkt", note: "Ein guter Tag für Gäste – behalte Terrasse und Reservierungen im Blick.", live: true };
  if (code === 3 || [45, 48].includes(code)) return { icon: "☁", temperature: `${Math.round(temperature)} °C`, status: "Bewölkt", note: "Heute lieber rechtzeitig Licht und Atmosphäre vorbereiten.", live: true };
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return { icon: "🌧", temperature: `${Math.round(temperature)} °C`, status: "Regnerisch", note: "Regenjacke nicht vergessen – und den Eingangsbereich besonders im Blick behalten.", live: true };
  if ([71, 73, 75, 77, 85, 86].includes(code)) return { icon: "❄", temperature: `${Math.round(temperature)} °C`, status: "Schnee", note: "Plane etwas mehr Zeit für Wege und die Vorbereitung ein.", live: true };
  return { icon: "⛈", temperature: `${Math.round(temperature)} °C`, status: "Unbeständig", note: "Behalte das Wetter im Blick und sichere den Außenbereich rechtzeitig.", live: true };
};

const nav: Record<Company, string[]> = {
  Restaurant: ["Übersicht", "Assistent", "Meine Dokumente", "Beleg hochladen", "Betriebscheck", "Aufgaben", "Reservierungen", "Teamchat", "Außenwirkung", "Bestand & Einkauf", "Rangliste", "Arbeitszeit", "Ideenkalender", "Infos & Dokumente"],
  Apartments: ["Übersicht", "Assistent", "Meine Dokumente", "Beleg hochladen", "Lodgify-Plan", "Aufgaben", "Teamchat", "Bestand & Einkauf", "Rangliste", "Arbeitszeit", "Apartments", "Infos & Dokumente"],
  Buchhaltung: ["Übersicht", "Assistent", "Meine Dokumente", "Aufgaben & Erinnerungen", "Belege", "Kassenbuch", "Konto & Karte", "Personal", "Monatliche Einnahmen & Ausgaben", "Monatspaket", "Teamchat"],
};
const titles: Record<Company, string> = { Restaurant: "Robertino’s Vinothek & Tapasbar", Apartments: "City Apartments Trier GmbH", Buchhaltung: "Buchhaltung" };
const accountingCompanyLabel = (company: AccountingCompany) => company === "Patisserie" ? "Patisserie GmbH" : titles[company];
const teams: Record<Company, string[]> = { Restaurant: ["Moritz", "Barbara", "Natalie"], Apartments: ["Carmen", "Kremena", "Natalie", "Moritz", "Barbara"], Buchhaltung: ["Petra"] };

export default function Home() {
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<AuthenticatedUser | null>(null);
  const [company, setCompany] = useState<Company>("Restaurant");
  const [adminHome, setAdminHome] = useState(true);
  const [area, setArea] = useState("Übersicht");
  const [notice, setNotice] = useState("");
  const [showLodgify, setShowLodgify] = useState(false);
  const [showDropbox, setShowDropbox] = useState(false);
  const [showGetMyInvoices, setShowGetMyInvoices] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [lodgifyApiKey, setLodgifyApiKey] = useState("");
  const [getMyInvoicesApiKey, setGetMyInvoicesApiKey] = useState("");
  const [getMyInvoicesAccountId, setGetMyInvoicesAccountId] = useState("");
  const [message, setMessage] = useState("");
  const [chat, setChat] = useState(["Barbara: Die neue Speisekarte ist online.", "Moritz: Kühltheke braucht morgen einen Check."]);
  const [assistantMessage, setAssistantMessage] = useState("");
  const [assistantChats, setAssistantChats] = useState<Record<AssistantScope, AssistantChatMessage[]>>({
    "RG Group": [{ author: "assistant", body: "Hallo Chef. Womit soll ich dir helfen?" }],
    Restaurant: [{ author: "assistant", body: "Hallo Chef. Wobei soll ich dich im Restaurant unterstützen?" }],
    Apartments: [{ author: "assistant", body: "Hallo Chef. Wobei soll ich dich bei den Apartments unterstützen?" }],
    Buchhaltung: [{ author: "assistant", body: "Hallo Chef. Wobei soll ich dich in der Buchhaltung unterstützen?" }],
  });
  const [assistantAttachments, setAssistantAttachments] = useState<Record<AssistantScope, File | null>>({
    "RG Group": null,
    Restaurant: null,
    Apartments: null,
    Buchhaltung: null,
  });
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [lastSpokenAnswer, setLastSpokenAnswer] = useState("");
  const [liveVoice, setLiveVoice] = useState(false);
  const [liveVoiceStatus, setLiveVoiceStatus] = useState("");
  const [pendingAssistantAction, setPendingAssistantAction] = useState<PendingAssistantAction | null>(null);
  const [confirmingAssistantAction, setConfirmingAssistantAction] = useState(false);
  const [appRevision, setAppRevision] = useState(0);
  const [integrations, setIntegrations] = useState<IntegrationStatus | null>(null);
  const [lodgifySyncing, setLodgifySyncing] = useState(false);
  const [lodgifyRetrySeconds, setLodgifyRetrySeconds] = useState(0);
  const [getMyInvoicesTesting, setGetMyInvoicesTesting] = useState(false);
  const [getMyInvoicesResetting, setGetMyInvoicesResetting] = useState(false);
  const [getMyInvoicesRetrySeconds, setGetMyInvoicesRetrySeconds] = useState(0);
  const lodgifySyncInFlightRef = useRef(false);
  const getMyInvoicesTestInFlightRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const liveConnectionRef = useRef<RTCPeerConnection | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const liveAudioRef = useRef<HTMLAudioElement | null>(null);
  const liveEventsRef = useRef<RTCDataChannel | null>(null);
  const liveScopeRef = useRef<AssistantScope>("RG Group");
  const liveTranscriptRef = useRef(new Map<string, string>());
  const liveInputItemsRef = useRef(new Set<string>());
  const [employeePreview, setEmployeePreview] = useState<string | null>(null);
  const [weather, setWeather] = useState<WeatherInfo>(weatherFallback);
  const requestedEmployee = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("employee")?.trim().toLowerCase() ?? "" : "";
  const assistantScope: AssistantScope = adminHome ? "RG Group" : company;
  const assistantChat = assistantChats[assistantScope];
  const assistantAttachment = assistantAttachments[assistantScope];
  const setAssistantAttachment = (scope: AssistantScope, file: File | null) => setAssistantAttachments((current) => ({ ...current, [scope]: file }));
  const changeCompany = (next: Company) => { setCompany(next); setArea("Übersicht"); setAdminHome(false); };
  const toast = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3500); };
  const send = () => { if (!message.trim()) return; setChat([...chat, `Robertino: ${message.trim()}`]); setMessage(""); toast("Nachricht wurde an das Team gesendet."); };
  const speakAssistantAnswer = async (text: string) => {
    setLastSpokenAnswer(text);
    try {
      const response = await fetch("/api/assistant/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      if (!response.ok) throw new Error();
      const audio = new Audio(URL.createObjectURL(await response.blob()));
      await audio.play();
    } catch {
      toast("Tippe auf „Antwort vorlesen“, um die Audioantwort erneut zu starten.");
    }
  };
  const appendAssistantMessage = (scope: AssistantScope, author: AssistantHistoryMessage["author"], body: string, sources?: AssistantSource[]) => {
    const clean = body.trim();
    if (!clean) return;
    setAssistantChats((current) => ({ ...current, [scope]: [...(current[scope] ?? []), { author, body: clean, sources: sources?.length ? sources : undefined }] }));
  };
  const saveAssistantHistory = async (scope: AssistantScope, author: AssistantHistoryMessage["author"], body: string) => {
    const clean = body.trim();
    if (!clean) return;
    await fetch("/api/assistant/history", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope, author, body: clean }) }).catch(() => undefined);
  };
  const appendLiveTranscript = (scope: AssistantScope, author: AssistantHistoryMessage["author"], body: string, sources?: AssistantSource[]) => {
    const clean = body.replace(/\s+/g, " ").trim();
    if (!clean) return;
    appendAssistantMessage(scope, author, clean, sources);
    void saveAssistantHistory(scope, author, clean);
  };
  const prepareAssistantAction = (value: unknown, liveCallId?: string, scope: AssistantScope = liveScopeRef.current) => {
    if (!value || typeof value !== "object") return false;
    const action = value as Record<string, unknown>;
    const summary = typeof action.summary === "string" ? action.summary.trim() : "Änderung in der App vorbereiten";
    if (!action.kind || typeof action.kind !== "string") return false;
    setPendingAssistantAction({ action, summary: summary || "Änderung in der App vorbereiten", scope, liveCallId });
    return true;
  };
  const askAssistant = async (spokenQuestion?: string, speakAnswer = false) => {
    const question = (spokenQuestion ?? assistantMessage).trim();
    const scope: AssistantScope = adminHome ? "RG Group" : company;
    const attachment = assistantAttachments[scope] ?? null;
    if (!question && !attachment) return;
    const displayQuestion = question || `Datei angehängt: ${attachment!.name}`;
    const displayAttachment = attachment ? { name: attachment.name, type: attachment.type || "application/octet-stream", sizeBytes: attachment.size } : undefined;
    setAssistantMessage("");
    setAssistantChats((current) => ({ ...current, [scope]: [...(current[scope] ?? []), { author: "chef", body: displayQuestion, attachment: displayAttachment }, { author: "assistant", body: "Einen Moment …", pending: true }] }));
    try {
      const response = attachment
        ? await (() => {
          const form = new FormData();
          form.append("message", question);
          form.append("scope", scope);
          form.append("attachment", attachment);
          return fetch("/api/assistant", { method: "POST", body: form });
        })()
        : await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: question, scope }) });
      const data = await response.json().catch(() => ({})) as { answer?: string; proposal?: Record<string, unknown> | null; sources?: AssistantSource[]; error?: string };
      const answer = data.answer ?? data.error ?? "Der Assistent ist momentan nicht erreichbar.";
      setAssistantChats((current) => ({ ...current, [scope]: [...(current[scope] ?? []).slice(0, -1), { author: "assistant", body: answer, sources: data.sources?.length ? data.sources : undefined }] }));
      if (response.ok && attachment) setAssistantAttachment(scope, null);
      if (data.proposal) prepareAssistantAction(data.proposal, undefined, scope);
      if (speakAnswer && data.answer) void speakAssistantAnswer(data.answer);
    } catch {
      setAssistantChats((current) => ({ ...current, [scope]: [...(current[scope] ?? []).slice(0, -1), { author: "assistant", body: "Die Verbindung ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal." }] }));
    }
  };
  const toggleVoiceAssistant = async () => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast("Spracheingabe wird von diesem Browser nicht unterstützt.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordingChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size) recordingChunksRef.current.push(event.data); };
      recorder.onstop = async () => {
        setRecording(false);
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (!blob.size) return;
        setTranscribing(true);
        try {
          const form = new FormData();
          const extension = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
          form.append("audio", new File([blob], `sprachaufnahme.${extension}`, { type: blob.type || "audio/webm" }));
          const response = await fetch("/api/assistant/transcribe", { method: "POST", body: form });
          const data = await response.json().catch(() => ({})) as { text?: string; error?: string };
          if (!response.ok || !data.text) return toast(data.error ?? "Die Aufnahme konnte nicht verarbeitet werden.");
          await askAssistant(data.text, true);
        } finally { setTranscribing(false); }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      toast("Bitte erlaube den Mikrofonzugriff, um mit dem Assistenten zu sprechen.");
    }
  };
  const stopLiveVoice = () => {
    liveEventsRef.current?.close();
    liveEventsRef.current = null;
    liveConnectionRef.current?.close();
    liveConnectionRef.current = null;
    liveStreamRef.current?.getTracks().forEach((track) => track.stop());
    liveStreamRef.current = null;
    if (liveAudioRef.current) liveAudioRef.current.srcObject = null;
    liveTranscriptRef.current.clear();
    liveInputItemsRef.current.clear();
    setLiveVoice(false);
    setLiveVoiceStatus("Live-Chat beendet.");
  };
  const confirmAssistantAction = async () => {
    if (!pendingAssistantAction || confirmingAssistantAction) return;
    setConfirmingAssistantAction(true);
    try {
      const response = await fetch("/api/assistant/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: pendingAssistantAction.action }) });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; summary?: string; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error ?? "Die Änderung konnte nicht ausgeführt werden.");
      const summary = data.summary ?? pendingAssistantAction.summary;
      appendLiveTranscript(pendingAssistantAction.scope, "assistant", `Erledigt: ${summary}`);
      if (pendingAssistantAction.liveCallId && liveEventsRef.current?.readyState === "open") {
        liveEventsRef.current.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: pendingAssistantAction.liveCallId, output: JSON.stringify({ ok: true, summary }) } }));
        liveEventsRef.current.send(JSON.stringify({ type: "response.create" }));
      }
      setAppRevision((revision) => revision + 1);
      setPendingAssistantAction(null);
      toast("Die bestätigte Änderung ist in der App gespeichert.");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Die Änderung konnte nicht ausgeführt werden.");
    } finally { setConfirmingAssistantAction(false); }
  };
  const cancelAssistantAction = () => {
    if (pendingAssistantAction?.liveCallId && liveEventsRef.current?.readyState === "open") {
      liveEventsRef.current.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: pendingAssistantAction.liveCallId, output: JSON.stringify({ ok: false, status: "cancelled_by_chef" }) } }));
      liveEventsRef.current.send(JSON.stringify({ type: "response.create" }));
    }
    setPendingAssistantAction(null);
  };
  const loadAssistantHistory = async (scope: AssistantScope) => {
    const response = await fetch(`/api/assistant/history?scope=${encodeURIComponent(scope)}`);
    const data = await response.json().catch(() => ({})) as { messages?: AssistantHistoryMessage[] };
    if (!response.ok || !data.messages?.length) return;
    setAssistantChats((current) => ({ ...current, [scope]: data.messages!.map((item) => ({ author: item.author, body: item.body })) }));
  };
  const loadIntegrations = async () => {
    const response = await fetch("/api/integrations");
    const data = await response.json().catch(() => null) as IntegrationStatus | null;
    if (response.ok && data) setIntegrations(data);
  };
  const saveLodgifyConnection = async () => {
    const apiKey = lodgifyApiKey.trim();
    if (!apiKey) return;
    const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save_lodgify_key", apiKey }) });
    const data = await response.json().catch(() => ({})) as { summary?: string; error?: string };
    if (!response.ok) return toast(data.error ?? "Lodgify konnte noch nicht sicher vorbereitet werden.");
    setLodgifyApiKey("");
    setShowLodgify(false);
    await loadIntegrations();
    toast(data.summary ?? "Lodgify ist sicher vorbereitet.");
  };
  const syncLodgifyConnection = async () => {
    if (lodgifySyncInFlightRef.current || lodgifyRetrySeconds > 0) return;
    lodgifySyncInFlightRef.current = true;
    setLodgifySyncing(true);
    try {
      const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "sync_lodgify" }) });
      const data = await response.json().catch(() => ({})) as { summary?: string; error?: string; retryNotBefore?: string };
      if (!response.ok) {
        await loadIntegrations();
        return toast(data.error ?? "Lodgify konnte gerade nicht abgeglichen werden.");
      }
      await loadIntegrations();
      toast(data.summary ?? "Lodgify wurde abgeglichen.");
    } finally {
      lodgifySyncInFlightRef.current = false;
      setLodgifySyncing(false);
    }
  };
  const saveGetMyInvoicesConnection = async () => {
    const apiKey = getMyInvoicesApiKey.trim();
    const accountId = getMyInvoicesAccountId.trim().replace(/\s+/g, "").replace(/^G-/i, "");
    if (!/^\d+(?:-\d+)*$/.test(accountId) || (!integrations?.getMyInvoices.configured && !apiKey)) return;
    const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save_getmyinvoices_key", apiKey, accountId }) });
    const data = await response.json().catch(() => ({})) as { summary?: string; error?: string };
    if (!response.ok) return toast(data.error ?? "GetMyInvoices konnte noch nicht sicher vorbereitet werden.");
    setGetMyInvoicesApiKey("");
    await loadIntegrations();
    toast(data.summary ?? "GetMyInvoices ist sicher vorbereitet.");
  };
  const testGetMyInvoicesConnection = async () => {
    if (getMyInvoicesTestInFlightRef.current || getMyInvoicesRetrySeconds > 0) return;
    getMyInvoicesTestInFlightRef.current = true;
    setGetMyInvoicesTesting(true);
    try {
      const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test_getmyinvoices" }) });
      const data = await response.json().catch(() => ({})) as { summary?: string; error?: string; retryNotBefore?: string };
      await loadIntegrations();
      if (!response.ok) return toast(data.error ?? "GetMyInvoices konnte nicht geprüft werden.");
      toast(data.summary ?? "GetMyInvoices-Verbindung ist erreichbar.");
    } finally {
      getMyInvoicesTestInFlightRef.current = false;
      setGetMyInvoicesTesting(false);
    }
  };
  const resetGetMyInvoicesConnection = async () => {
    if (!window.confirm("Nur die gespeicherte GetMyInvoices-Verbindung zurücksetzen? Dropbox, Belege und Buchhaltungsdaten bleiben unverändert.")) return;
    setGetMyInvoicesResetting(true);
    try {
      const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reset_getmyinvoices" }) });
      const data = await response.json().catch(() => ({})) as { summary?: string; error?: string };
      if (!response.ok) return toast(data.error ?? "GetMyInvoices konnte nicht zurückgesetzt werden.");
      setGetMyInvoicesApiKey("");
      setGetMyInvoicesAccountId("");
      await loadIntegrations();
      toast(data.summary ?? "GetMyInvoices wurde zurückgesetzt.");
    } finally {
      setGetMyInvoicesResetting(false);
    }
  };
  const activateGetMyInvoicesSource = async () => {
    const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "choose_accounting_source", provider: "getmyinvoices" }) });
    const data = await response.json().catch(() => ({})) as { summary?: string; error?: string };
    if (!response.ok) return toast(data.error ?? "GetMyInvoices konnte nicht als Buchhaltungsquelle aktiviert werden.");
    await loadIntegrations();
    toast(data.summary ?? "GetMyInvoices ist als Buchhaltungsquelle aktiviert.");
  };
  const startDropboxConnection = async () => {
    const response = await fetch("/api/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start_dropbox" }) });
    const data = await response.json().catch(() => ({})) as { authorizeUrl?: string; error?: string };
    if (!response.ok || !data.authorizeUrl) return toast(data.error ?? "Die sichere Dropbox-Anmeldung ist noch nicht vollständig eingerichtet.");
    window.location.assign(data.authorizeUrl);
  };
  const sendLiveFunctionOutput = (callId: string, output: Record<string, unknown>) => {
    const events = liveEventsRef.current;
    if (events?.readyState !== "open") return;
    events.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: JSON.stringify(output) } }));
    events.send(JSON.stringify({ type: "response.create" }));
  };
  const researchLiveWeb = async (callId: string | undefined, rawArguments: string) => {
    if (!callId) return;
    let query = "";
    try {
      const parsed = JSON.parse(rawArguments) as { query?: unknown };
      query = typeof parsed.query === "string" ? parsed.query.trim() : "";
    } catch { /* Die Antwort unten informiert das Sprachmodell über ungültige Werkzeugdaten. */ }
    if (!query) return sendLiveFunctionOutput(callId, { ok: false, error: "Die Internet-Recherche braucht eine konkrete Suchfrage." });
    const scope = liveScopeRef.current;
    appendLiveTranscript(scope, "system", "Ich recherchiere aktuelle Informationen im Internet …");
    try {
      const response = await fetch("/api/assistant/web", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }) });
      const data = await response.json().catch(() => ({})) as { answer?: string; sources?: AssistantSource[]; error?: string };
      if (!response.ok || !data.answer) throw new Error(data.error ?? "Die Internet-Recherche ist momentan nicht erreichbar.");
      if (data.sources?.length) appendLiveTranscript(scope, "system", "Quellen der Internet-Recherche", data.sources);
      sendLiveFunctionOutput(callId, { ok: true, answer: data.answer, sources: data.sources ?? [] });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Die Internet-Recherche ist momentan nicht erreichbar.";
      appendLiveTranscript(scope, "system", message);
      sendLiveFunctionOutput(callId, { ok: false, error: message });
    }
  };
  const toggleLiveVoice = async () => {
    if (liveVoice || liveConnectionRef.current) return stopLiveVoice();
    if (!navigator.mediaDevices?.getUserMedia) return toast("Dieser Browser unterstützt keine Live-Sprachverbindung.");
    setLiveVoiceStatus("Live-Verbindung wird aufgebaut …");
    try {
      liveScopeRef.current = adminHome ? "RG Group" : company;
      liveTranscriptRef.current.clear();
      liveInputItemsRef.current.clear();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const connection = new RTCPeerConnection();
      liveStreamRef.current = stream;
      liveConnectionRef.current = connection;
      const events = connection.createDataChannel("oai-events");
      liveEventsRef.current = events;
      events.onmessage = (event) => {
        let payload: Record<string, unknown>;
        try { payload = JSON.parse(String(event.data)) as Record<string, unknown>; } catch { return; }
        const type = String(payload.type ?? "");
        const itemId = typeof payload.item_id === "string" ? payload.item_id : "";
        const responseId = typeof payload.response_id === "string" ? payload.response_id : itemId || "live-response";
        if (type === "conversation.item.input_audio_transcription.completed") {
          const transcript = typeof payload.transcript === "string" ? payload.transcript : "";
          if (transcript && (!itemId || !liveInputItemsRef.current.has(itemId))) {
            if (itemId) liveInputItemsRef.current.add(itemId);
            appendLiveTranscript(liveScopeRef.current, "chef", transcript);
          }
          return;
        }
        if (type === "response.output_audio_transcript.delta" || type === "response.audio_transcript.delta") {
          const delta = typeof payload.delta === "string" ? payload.delta : "";
          if (delta) liveTranscriptRef.current.set(responseId, `${liveTranscriptRef.current.get(responseId) ?? ""}${delta}`);
          return;
        }
        if (type === "response.output_audio_transcript.done" || type === "response.audio_transcript.done") {
          const transcript = typeof payload.transcript === "string" ? payload.transcript : liveTranscriptRef.current.get(responseId) ?? "";
          if (transcript) appendLiveTranscript(liveScopeRef.current, "assistant", transcript);
          liveTranscriptRef.current.delete(responseId);
          return;
        }
        if (type === "response.function_call_arguments.done" && payload.name === "propose_app_action") {
          const rawArguments = typeof payload.arguments === "string" ? payload.arguments : "{}";
          const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
          try {
            const proposed = JSON.parse(rawArguments);
            if (prepareAssistantAction(proposed, callId)) {
              appendLiveTranscript(liveScopeRef.current, "assistant", "Ich habe die Änderung vorbereitet. Bitte bestätige sie im Chat.");
            }
          } catch { /* Ungültige Werkzeugdaten werden nicht ausgeführt. */ }
          return;
        }
        if (type === "response.function_call_arguments.done" && payload.name === "research_web") {
          const rawArguments = typeof payload.arguments === "string" ? payload.arguments : "{}";
          const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
          void researchLiveWeb(callId, rawArguments);
          return;
        }
        if (type === "error") {
          const error = payload.error as { message?: string } | undefined;
          if (error?.message) setLiveVoiceStatus(`Live-Hinweis: ${error.message}`);
        }
      };
      events.onopen = () => {
        events.send(JSON.stringify({ type: "response.create", response: { instructions: "Begrüße Chef kurz auf Deutsch und sag, dass du live zuhörst." } }));
      };
      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      connection.ontrack = ({ streams }) => {
        if (!liveAudioRef.current || !streams[0]) return;
        liveAudioRef.current.srcObject = streams[0];
        void liveAudioRef.current.play().catch(() => undefined);
      };
      connection.onconnectionstatechange = () => {
        if (connection.connectionState === "connected") { setLiveVoice(true); setLiveVoiceStatus("Live – sprich einfach. Jede Aussage erscheint gleichzeitig schriftlich im passenden Assistenten-Chat."); }
        if (["failed", "disconnected", "closed"].includes(connection.connectionState) && connection !== liveConnectionRef.current) return;
        if (["failed", "disconnected"].includes(connection.connectionState)) { stopLiveVoice(); toast("Die Live-Verbindung wurde beendet."); }
      };
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      await new Promise<void>((resolve) => {
        if (connection.iceGatheringState === "complete") return resolve();
        connection.onicegatheringstatechange = () => connection.iceGatheringState === "complete" && resolve();
      });
      const response = await fetch("/api/assistant/realtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: connection.localDescription?.sdp }),
      });
      if (!response.ok) throw new Error();
      await connection.setRemoteDescription({ type: "answer", sdp: await response.text() });
    } catch {
      stopLiveVoice();
      toast("Die Live-Sprachverbindung konnte noch nicht gestartet werden. Bitte erlaube das Mikrofon und versuche es erneut.");
    }
  };
  const ranks = company === "Apartments" ? ["Carmen", "Kremena", "Barbara", "Natalie", "Moritz"] : ["Moritz", "Barbara", "Natalie"];

  useEffect(() => {
    const savedAccountId = integrations?.getMyInvoices.accountLabel?.match(/\bG-(\d+(?:-\d+)*)\b/)?.[1];
    setGetMyInvoicesAccountId(savedAccountId ?? "");
  }, [integrations?.getMyInvoices.accountLabel]);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data: { user?: AuthenticatedUser }) => {
        const user = data.user;
        if (!user) throw new Error("Anmeldung fehlt.");
        const currentPath = `${window.location.pathname}${window.location.search}`;
        if (user.mustChangePassword) window.location.replace(`/change-password?next=${encodeURIComponent(currentPath)}`);
        else if (user.role !== "admin" && requestedEmployee && requestedEmployee !== user.username.toLowerCase()) window.location.replace("/");
        else {
          setAuthUser(user);
          setAuthReady(true);
        }
      })
      .catch(() => {
        const currentPath = `${window.location.pathname}${window.location.search}`;
        window.location.replace(`/login?next=${encodeURIComponent(currentPath)}`);
      });
  }, []);

  useEffect(() => {
    if (!authReady || authUser?.role !== "admin") return;
    void loadAssistantHistory(assistantScope);
  }, [authReady, authUser?.role, assistantScope]);

  useEffect(() => {
    if (!authReady || authUser?.role !== "admin") return;
    void loadIntegrations();
    const url = new URL(window.location.href);
    if (url.searchParams.get("integration") === "dropbox") {
      const status = url.searchParams.get("status");
      if (status === "verbunden") toast("Dropbox ist verbunden. Der Abgleich bleibt bis zur ersten Freigabe lesend.");
      else if (status) toast("Die Dropbox-Anmeldung wurde nicht abgeschlossen. Du kannst sie später erneut starten.");
      url.searchParams.delete("integration");
      url.searchParams.delete("status");
      window.history.replaceState({}, "", url.toString());
    }
  }, [authReady, authUser?.role]);

  useEffect(() => {
    const updateRetry = () => {
      const lodgifyRetryAt = integrations?.lodgify.retryNotBefore ? new Date(integrations.lodgify.retryNotBefore).getTime() : 0;
      const getMyInvoicesRetryAt = integrations?.getMyInvoices.retryNotBefore ? new Date(integrations.getMyInvoices.retryNotBefore).getTime() : 0;
      setLodgifyRetrySeconds(lodgifyRetryAt > Date.now() ? Math.ceil((lodgifyRetryAt - Date.now()) / 1000) : 0);
      setGetMyInvoicesRetrySeconds(getMyInvoicesRetryAt > Date.now() ? Math.ceil((getMyInvoicesRetryAt - Date.now()) / 1000) : 0);
    };
    updateRetry();
    const timer = window.setInterval(updateRetry, 1000);
    return () => window.clearInterval(timer);
  }, [integrations?.lodgify.retryNotBefore, integrations?.getMyInvoices.retryNotBefore]);

  useEffect(() => {
    fetch("https://api.open-meteo.com/v1/forecast?latitude=49.75&longitude=6.64&current=temperature_2m,weather_code&timezone=Europe%2FBerlin")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data) => setWeather(weatherFromCode(data.current.weather_code, data.current.temperature_2m)))
      .catch(() => setWeather({ icon: "☀", temperature: "—", status: "Wetter momentan nicht erreichbar", note: "Beim nächsten Öffnen versucht die App es erneut.", live: false }));
  }, []);

  useEffect(() => {
    const rememberSelectedAssistantFile = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "file" || !target.closest(".assistant-composer")) return;
      const file = target.files?.[0] ?? null;
      if (file) setAssistantAttachments((current) => ({ ...current, [assistantScope]: file }));
    };
    document.addEventListener("change", rememberSelectedAssistantFile);
    return () => document.removeEventListener("change", rememberSelectedAssistantFile);
  }, [assistantScope]);

  if (!authReady) return <main className="auth-page"><section className="auth-card"><small>RG Group</small><h1>Anmeldung wird geprüft …</h1><p>Bitte einen Moment.</p></section></main>;
  if (authUser && authUser.role !== "admin") return <EmployeePortal user={authUser} />;
  if (requestedEmployee === "natalie") return <NataliePortal />;
  const pendingActionForScope = pendingAssistantAction?.scope === assistantScope ? pendingAssistantAction : null;

  return <main className="app-shell" data-app-revision={appRevision}>
    <aside>
      <button className={`brand ${adminHome ? "active" : ""}`} onClick={() => setAdminHome(true)}><span>RG</span> Group</button><p>Deine Bereiche</p>
      {(Object.keys(titles) as Company[]).map((key) => <button className={!adminHome && company === key ? "active" : ""} onClick={() => changeCompany(key)} key={key}>{titles[key]}</button>)}
      <nav>{nav[company].map((item) => <button className={!adminHome && area === item ? "active" : ""} onClick={() => { setArea(item); setAdminHome(false); }} key={item}>{item}</button>)}</nav>
      <footer><b>Robertino</b><br/>Administrator</footer>
    </aside>
    <section className="main">
      <header><div><small>{adminHome ? "RG Group · Administrator" : `RG Group · ${titles[company]}`}</small><h1>{adminHome ? "Dein Überblick" : area}</h1></div></header>
      {adminHome ? <AdminHome messages={assistantChat} value={assistantMessage} onChange={setAssistantMessage} onSend={askAssistant} onLiveVoice={toggleLiveVoice} onStopLiveVoice={stopLiveVoice} liveVoice={liveVoice} liveVoiceStatus={liveVoiceStatus} pendingAction={pendingActionForScope} confirmingAction={confirmingAssistantAction} onConfirmAction={confirmAssistantAction} onCancelAction={cancelAssistantAction} toast={toast} weather={weather} /> : <>{area === "Übersicht" && <Overview company={company} openLodgify={() => setShowLodgify(true)} lodgify={integrations?.lodgify} bookings={integrations?.lodgifyBookings ?? []} onSyncLodgify={() => void syncLodgifyConnection()} syncingLodgify={lodgifySyncing} lodgifyRetrySeconds={lodgifyRetrySeconds} openAccountCard={() => setArea("Konto & Karte")} />}
      {area === "Assistent" && <Assistant company={company} messages={assistantChat} value={assistantMessage} onChange={setAssistantMessage} onSend={askAssistant} onVoice={toggleVoiceAssistant} recording={recording} transcribing={transcribing} onReadLast={() => lastSpokenAnswer && void speakAssistantAnswer(lastSpokenAnswer)} canReadLast={Boolean(lastSpokenAnswer)} onLiveVoice={toggleLiveVoice} onStopLiveVoice={stopLiveVoice} liveVoice={liveVoice} liveVoiceStatus={liveVoiceStatus} pendingAction={pendingActionForScope} confirmingAction={confirmingAssistantAction} onConfirmAction={confirmAssistantAction} onCancelAction={cancelAssistantAction} toast={toast} />}
      {area === "Meine Dokumente" && <MyDocuments toast={toast} />}
      {(area === "Beleg hochladen" || area === "Belege") && <ReceiptUpload company={company} toast={toast} />}
      {area === "Kassenbuch" && <CashbookPreparation toast={toast} />}
      {area === "Konto & Karte" && <AccountCardReconciliation toast={toast} />}
      {area === "Personal" && company === "Buchhaltung" && <Personnel />}
      {area === "Aufgaben & Erinnerungen" && <WorkAndReminders />}
      {area === "Aufgaben" && <PersonalTasks toast={toast} />}
      {area === "Betriebscheck" && <section className="grid two"><Card title="Service · vor dem Öffnen"><Task text="Bank, Terrasse und Eingang prüfen" assignee="Barbara"/><Task text="Kerzen, Licht und Musik einstellen" assignee="Natalie"/><Task text="Reservierungsplan und Besonderheiten lesen" assignee="Service"/><button onClick={() => toast("Betriebscheck an Service und Küche gesendet.")}>Check starten</button></Card><Card title="Küche · Reservierungs-Check"><p className="callout"><b>Heute:</b> 18 Reservierungen · 64 Personen · 2 Gruppen ab 6 Personen</p><Task text="Mise en Place gegen Reservierungen prüfen" assignee="Moritz"/><Task text="Fehlende Artikel sofort melden" assignee="Küche"/></Card></section>}
      {area === "Reservierungen" && <Reservations toast={toast} />}
      {area === "Außenwirkung" && <PublicPresence toast={toast} />}
      {area === "Lodgify-Plan" && <LodgifyPlan connection={integrations?.lodgify} bookings={integrations?.lodgifyBookings ?? []} onConnect={() => setShowLodgify(true)} onSync={() => void syncLodgifyConnection()} syncing={lodgifySyncing} retrySeconds={lodgifyRetrySeconds} />}
      {area === "Teamchat" && <LiveTeamChat company={company} contacts={teams[company]} />}
      {area === "Rangliste" && <section className="grid two"><Card title={`Monatsliste · ${titles[company]}`}>{ranks.map((person, index) => <div className="person" key={person}><b>{index + 1}. {person}</b><span>{36 - index * 5} Punkte</span></div>)}</Card><Card title="Jahresliste"><p>Jede erfüllte Aufgabe zählt einen Punkt. Aufgabeninhalte bleiben privat.</p></Card></section>}
      {area === "Arbeitszeit" && <Timesheet company={company} toast={toast} />}
      {area === "Monatliche Einnahmen & Ausgaben" && <MonthlyExpenses openDropbox={() => setShowDropbox(true)} openGetMyInvoices={() => setShowGetMyInvoices(true)} integrations={integrations} />}
      {area === "Ideenkalender" && <section className="grid two"><Card title="Nächste Ideenanfragen"><Task text="Valentinstag: Idee für einen Valentins-Cocktail?" assignee="Service · 14 Tage vorher"/><Task text="Saisonprodukt: Idee für ein Tapas-Special?" assignee="Küche · 14 Tage vorher"/><button onClick={() => toast("Neuer Anlass als Entwurf angelegt.")}>Anlass anlegen</button></Card><Card title="Automatischer Ablauf"><p>Service und Küche erhalten rechtzeitig vor Feiertagen, Saisons und Anlässen eine einfache Ideenanfrage. Antworten funktionieren per Auswahl und optionalem Text.</p></Card></section>}
      {area === "Infos & Dokumente" && <Card title="Infos & Dokumente">{company === "Restaurant" ? <><a className="document" href="https://www.tapas-trier.de/speisekarte/" target="_blank">Speisekarte <span>Webseite öffnen</span></a><button className="document" onClick={() => toast("Allergenübersicht wird nach Upload geöffnet.")}>Allergenübersicht <span>PDF</span></button></> : <button className="document" onClick={() => toast("Dokumentbereich geöffnet.")}>Arbeitsanweisung <span>Öffnen</span></button>}</Card>}
      {!["Übersicht", "Assistent", "Meine Dokumente", "Beleg hochladen", "Belege", "Kassenbuch", "Konto & Karte", "Aufgaben & Erinnerungen", "Aufgaben", "Betriebscheck", "Reservierungen", "Lodgify-Plan", "Teamchat", "Außenwirkung", "Rangliste", "Arbeitszeit", "Personal", "Monatliche Einnahmen & Ausgaben", "Ideenkalender", "Infos & Dokumente"].includes(area) && <Card title={area}><p>Dieser Bereich ist vorbereitet. Neue Einträge werden in der Live-App dauerhaft gespeichert und an die zuständigen Personen gesendet.</p><button onClick={() => toast(`${area}: neuer Entwurf angelegt.`)}>+ Neu anlegen</button></Card>}</>}
    </section>
    <audio ref={liveAudioRef} autoPlay playsInline />
    {pendingActionForScope && <AssistantActionConfirmation pendingAction={pendingActionForScope} busy={confirmingAssistantAction} onConfirm={confirmAssistantAction} onCancel={cancelAssistantAction} />}
    {liveVoice && <button className="live-stop live-stop-dock" onClick={stopLiveVoice}>■ Live-Chat stoppen</button>}
    {notice && <div className="toast">{notice}</div>}
    {showLodgify && <div className="modal-backdrop"><div className="modal"><button className="close" onClick={() => { setShowLodgify(false); setLodgifyApiKey(""); }}>×</button><small>City Apartments Trier GmbH</small><h2>Lodgify verbinden</h2><p>Der Schlüssel wird nur verschlüsselt im geschützten Serverbereich abgelegt – niemals im Chat oder auf dem iPhone sichtbar.</p>{integrations?.lodgify.configured ? <p className="hint">{integrations.lodgify.status === "connected" ? `Verbunden · letzter Abgleich ${integrations.lodgify.lastSyncedAt ? formatChatTimestamp(integrations.lodgify.lastSyncedAt) : "gerade eben"}` : "Schlüssel ist gespeichert und bereit für den ersten lesenden Abgleich."}</p> : null}{integrations?.lodgify.lastError ? <p className="callout">{integrations.lodgify.lastError}</p> : null}<label className="secure-field"><span>{integrations?.lodgify.configured ? "Lodgify API-Schlüssel ersetzen" : "Lodgify API-Schlüssel"}</span><input type="password" autoComplete="off" value={lodgifyApiKey} onChange={(e) => setLodgifyApiKey(e.target.value)} placeholder={integrations?.lodgify.configured ? "Nur bei einem neuen Schlüssel einfügen" : "API-Schlüssel hier einfügen"}/><small>{integrations?.lodgify.configured ? "Der bestehende Schlüssel bleibt gespeichert, bis du hier einen neuen sicher speicherst." : "Vor dem ersten Abgleich wird der Schlüssel verschlüsselt gespeichert."}</small></label><div className="connection-scope"><b>Freigegebener Startumfang</b><span>✓ Buchungen und Check-outs lesen</span><span>✓ Reinigungsaufgaben in RG Group vorbereiten</span><span>✓ Änderungen in Lodgify weiterhin nur nach deiner Bestätigung</span></div>{integrations?.lodgify.configured ? <button disabled={lodgifySyncing || lodgifyRetrySeconds > 0} onClick={() => void syncLodgifyConnection()}>{lodgifySyncing ? "Lodgify wird abgeglichen …" : lodgifyRetrySeconds > 0 ? `Erneut möglich in ${retryWaitLabel(lodgifyRetrySeconds)}` : "Jetzt Buchungen abgleichen"}</button> : null}<button className={integrations?.lodgify.configured ? "outline" : ""} disabled={lodgifyApiKey.trim().length < 12} onClick={() => void saveLodgifyConnection()}>{integrations?.lodgify.configured ? "Neuen Schlüssel sicher speichern" : "Sicher speichern und vorbereiten"}</button></div></div>}
    {showDropbox && <div className="modal-backdrop"><div className="modal dropbox-modal"><button className="close" onClick={() => setShowDropbox(false)}>×</button><small>RG Group · Administrator</small><h2>„Roh im Pott“ verbinden</h2><p>Es wird genau ein Dropbox-Geschäftskonto verbunden, das Zugriff auf den gemeinsamen Rohordner <b>Roh im Pott</b> hat. Mitarbeitende erhalten keinen Dropbox-Zugriff.</p><ol className="install-steps"><li>Zuerst mit dem Dropbox-Geschäftskonto anmelden, in dem „Roh im Pott“ sichtbar ist.</li><li>Nur lesenden Zugriff auf Dateinamen, Metadaten und Inhalte freigeben.</li><li>Nach erfolgreicher Verbindung startet der Import ausschließlich über den separaten manuellen Admin-Button.</li></ol><div className="connection-scope"><b>Prüfbare Firmenzuordnung pro Dokument</b><span>✓ Patisserie GmbH</span><span>✓ Robertino’s Vinothek & Tapasbar</span><span>✓ Unklare oder widersprüchliche Fälle bleiben „Admin-Prüfung erforderlich“</span><span>Keine Datei verändert, verschoben, gelöscht oder automatisch als Ausgabe gebucht</span></div><p className="hint">{integrations?.dropbox.status === "connected" ? `Dropbox ist lesend verbunden${integrations.dropbox.accountLabel ? ` · ${integrations.dropbox.accountLabel}` : ""}. Der kontrollierte Import kann nun bewusst gestartet werden.` : "Die offizielle Dropbox-Anmeldung startet ausschließlich nach dem folgenden bewussten Admin-Klick. Passwort und Token werden nie im Chat eingegeben."}</p><button onClick={() => void startDropboxConnection()}>{integrations?.dropbox.status === "connected" ? "Dropbox-Verbindung erneut autorisieren" : "Dropbox-Anmeldung bewusst starten"}</button>{integrations?.dropbox.status === "connected" ? <DropboxDocumentReview /> : null}</div></div>}
    {showGetMyInvoices && <GetMyInvoicesModal connection={integrations?.getMyInvoices} accountingImportSource={integrations?.accountingImportSource ?? "undecided"} apiKey={getMyInvoicesApiKey} setApiKey={setGetMyInvoicesApiKey} accountId={getMyInvoicesAccountId} setAccountId={setGetMyInvoicesAccountId} testing={getMyInvoicesTesting} resetting={getMyInvoicesResetting} retrySeconds={getMyInvoicesRetrySeconds} onSave={saveGetMyInvoicesConnection} onTest={testGetMyInvoicesConnection} onReset={resetGetMyInvoicesConnection} onActivate={activateGetMyInvoicesSource} onClose={() => { setShowGetMyInvoices(false); setGetMyInvoicesApiKey(""); }} />}
    {showInstallHelp && <div className="modal-backdrop"><div className="modal"><button className="close" onClick={() => setShowInstallHelp(false)}>×</button><small>RG Group auf dem iPhone</small><h2>App auf den Home-Bildschirm legen</h2><ol className="install-steps"><li>Öffne diesen Link in <b>Safari</b> auf deinem iPhone.</li><li>Tippe unten auf <b>Teilen</b> (Quadrat mit Pfeil).</li><li>Wähle <b>Zum Home-Bildschirm</b> und danach <b>Hinzufügen</b>.</li></ol><p className="hint">Danach startet RG Group wie eine eigene App. Der persönliche sichere Login und der echte Live-Assistent folgen mit dem Serverteil.</p><button onClick={() => setShowInstallHelp(false)}>Verstanden</button></div></div>}
    {employeePreview && <EmployeePreview name={employeePreview} onClose={() => setEmployeePreview(null)} />}
  </main>;
}

function GetMyInvoicesModal({ connection, accountingImportSource, apiKey, setApiKey, accountId, setAccountId, testing, resetting, retrySeconds, onSave, onTest, onReset, onActivate, onClose }: { connection?: IntegrationConnection; accountingImportSource: AccountingImportSource; apiKey: string; setApiKey: (value: string) => void; accountId: string; setAccountId: (value: string) => void; testing: boolean; resetting: boolean; retrySeconds: number; onSave: () => Promise<void>; onTest: () => Promise<void>; onReset: () => Promise<void>; onActivate: () => Promise<void>; onClose: () => void }) {
  const accountIdReady = /^\d+(?:-\d+)*$/.test(accountId.trim().replace(/\s+/g, "").replace(/^G-/i, ""));
  const storedAccountIdReady = Boolean(connection?.accountLabel?.match(/\bG-\d+(?:-\d+)*\b/));
  const saveReady = accountIdReady && (connection?.configured || apiKey.trim().length >= 12);
  return <div className="modal-backdrop"><div className="modal getmyinvoices-modal"><button className="close" onClick={onClose}>×</button><small>RG Group · Administrator</small><h2>GetMyInvoices verbinden & übernehmen</h2><p>GetMyInvoices verwendet einen API-Schlüssel und die vollständige Kontonummer aus der oberen rechten Ecke. Der Schlüssel wird ausschließlich verschlüsselt im Serverbereich gespeichert und niemals im Chat angezeigt.</p>{connection?.configured ? <p className="callout">{connection.status === "connected" ? "Verbindung geprüft · bereit für den kontrollierten Gesamtimport." : storedAccountIdReady ? "Zugangsdaten sicher gespeichert · Verbindung noch nicht geprüft." : "API-Schlüssel gespeichert · bitte noch die Kontonummer ergänzen."}</p> : <p className="hint">Noch kein Schlüssel gespeichert. Dropbox bleibt unabhängig davon unverändert.</p>}{connection?.lastError ? <p className="callout">{connection.lastError}</p> : null}<label className="secure-field"><span>GetMyInvoices-Kontonummer</span><input name="getmyinvoices-account-id" inputMode="text" pattern="[0-9-]*" autoComplete="one-time-code" value={accountId} onChange={(event) => setAccountId(event.target.value.replace(/[^0-9-]/g, ""))} placeholder="Kennung hinter G-, z. B. 1234567-0"/><small>Die vollständige Kennung hinter „G-“ eingeben – einen vorhandenen Bindestrich beibehalten.</small></label><label className="secure-field"><span>{connection?.configured ? "GetMyInvoices-API-Schlüssel ersetzen" : "GetMyInvoices-API-Schlüssel"}</span><input type="text" className="masked-secret-input" name="getmyinvoices-api-key" inputMode="text" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={connection?.configured ? "Nur bei einem neuen Schlüssel ausfüllen" : "API-Schlüssel ausschließlich hier einfügen"}/><small>Den Schlüssel ausschließlich hier einfügen – nicht in den Chat.</small></label><div className="connection-scope"><b>Kontrollierter, app-seitig lesender Umfang</b><span>✓ alle Dokumentmetadaten, Originale und Anlagen paginiert lesen</span><span>✓ nach Patisserie, Robertino’s, City Apartments und Admin-Prüfung sortieren</span><span>✓ Dubletten über Datei-Fingerabdruck verhindern</span><span>✓ in GetMyInvoices keine Dokumente ändern, hochladen oder löschen</span><span>✓ keine automatische Monatsbuchung ohne Admin-Prüfung</span></div><div className="integration-actions">{connection?.configured ? <button disabled={testing || resetting || retrySeconds > 0 || !storedAccountIdReady} onClick={() => void onTest()}>{testing ? "Verbindung wird geprüft …" : retrySeconds > 0 ? `Erneut möglich in ${retryWaitLabel(retrySeconds)}` : storedAccountIdReady ? "Verbindung prüfen" : "Kontonummer zuerst speichern"}</button> : null}<button className={connection?.configured ? "outline" : ""} disabled={resetting || !saveReady} onClick={() => void onSave()}>{connection?.configured ? apiKey.trim() ? "Kontonummer und neuen Schlüssel speichern" : "Kontonummer speichern" : "Zugang sicher speichern"}</button>{connection?.configured ? <button className="outline" disabled={testing || resetting} onClick={() => void onReset()}>{resetting ? "Verbindung wird zurückgesetzt …" : "GetMyInvoices zurücksetzen"}</button> : null}</div>{connection?.status === "connected" && accountingImportSource === "undecided" ? <button onClick={() => void onActivate()}>GetMyInvoices als alleinige Quelle aktivieren</button> : null}{accountingImportSource === "dropbox" ? <p className="callout">Dropbox ist bereits als führende Quelle festgelegt. Ein Wechsel benötigt zuerst die kontrollierte Dublettenprüfung.</p> : null}{connection?.status === "connected" && accountingImportSource === "getmyinvoices" ? <GetMyInvoicesDocumentReview /> : null}<p className="source-separation-note">Originale und Anlagen werden vollständig übernommen. Erst die spätere Admin-Freigabe eines einzelnen Belegs übernimmt ihn genau einmal in Belege und Monatsausgaben.</p></div></div>;
}

type LiveRoom = { id: number; name: string; kind: "group" | "private"; company: string | null; slug: string; unreadCount?: number };
type ChatAttachment = { name: string; type: string; sizeBytes: number };
type LiveMessage = { id: number; body: string; createdAt: string; author: string; authorId: number; isOwn: boolean; seenBy?: string[]; attachment?: ChatAttachment };
type PushSetup = {
  configured: boolean;
  publicKey?: string;
  subscribed: boolean;
  chatEnabled: boolean;
  taskEnabled: boolean;
  sound: boolean;
  vibration: boolean;
  error?: string;
};
const formatChatTimestamp = (value: string) => {
  const date = new Date(value);
  const weekday = new Intl.DateTimeFormat("de-DE", { weekday: "short" }).format(date).toUpperCase();
  const day = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" }).format(date);
  const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return `${weekday} ${day}, ${time}`;
};
const receiptColor = (name: string) => ({ Moritz: "#55a7ff", Barbara: "#51b878", Natalie: "#ec6a7d", Carmen: "#ba8cea", Kremena: "#e8a65d", Petra: "#63bfc0" }[name] ?? "#d6ae57");

function AssistantMessageList({ messages }: { messages: AssistantChatMessage[] }) {
  const label = (author: AssistantHistoryMessage["author"]) => author === "chef" ? "Chef" : author === "system" ? "System" : "RG Assistent";
  return <div className="messages assistant-messages">{messages.map((message, index) => {
    const attachmentUrl = message.id ? `/api/assistant/attachment?messageId=${message.id}` : null;
    const attachment = message.attachment;
    return <div className={`assistant-message ${message.pending ? "pending" : ""}`} key={`${message.id ?? "new"}-${message.author}-${message.body}-${index}`}>
      <p><b>{label(message.author)}</b>: {message.body}</p>
      {attachment ? <div className="assistant-media">
        {attachment.type.startsWith("image/") && attachmentUrl ? <img src={attachmentUrl} alt={`Angehängt: ${attachment.name}`} /> : null}
        {attachmentUrl ? <a href={attachmentUrl} target="_blank" rel="noreferrer">{attachment.type.startsWith("image/") ? "📷" : "📎"} {attachment.name}</a> : <span>{attachment.type.startsWith("image/") ? "📷" : "📎"} {attachment.name}</span>}
      </div> : null}
      {message.sources?.length ? <div className="assistant-sources"><small>Quellen</small>{message.sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.title || new URL(source.url).hostname}</a>)}</div> : null}
    </div>;
  })}</div>;
}

function AssistantComposer({ value, attachment, onChange, onAttachmentChange, onSend, onLiveVoice, onStopLiveVoice, liveVoice }: { value: string; attachment: File | null; onChange: (value: string) => void; onAttachmentChange: (file: File | null) => void; onSend: () => void; onLiveVoice: () => void; onStopLiveVoice: () => void; liveVoice: boolean }) {
  const chooseAttachment = (file: File | null, input: HTMLInputElement) => {
    onAttachmentChange(file);
    input.value = "";
  };
  const canSend = Boolean(value.trim() || attachment);
  return <>
    {attachment ? <div className="pending-assistant-file"><span>{attachment.type.startsWith("image/") ? "📷" : "📎"} {attachment.name}</span><button type="button" className="outline" onClick={() => onAttachmentChange(null)}>Entfernen</button></div> : null}
    <div className="composer assistant-composer">
      <input value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSend(); } }} placeholder="Schreibe, was ich für dich erledigen soll …" />
      <button type="button" className="send-icon" aria-label="Nachricht senden" title="Senden" disabled={!canSend} onClick={onSend}>✉</button>
      <label className="attachment-button" aria-label="Foto aufnehmen" title="Foto aufnehmen">📷<input type="file" accept="image/*" capture="environment" onChange={(event) => chooseAttachment(event.target.files?.[0] ?? null, event.currentTarget)} /></label>
      <label className="attachment-button" aria-label="Datei auswählen" title="Datei auswählen">📎<input type="file" accept="image/*,video/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt" onChange={(event) => chooseAttachment(event.target.files?.[0] ?? null, event.currentTarget)} /></label>
      <button type="button" className={`voice-button composer-live-button ${liveVoice ? "live-stop" : ""}`} aria-label={liveVoice ? "Live-Gespräch beenden" : "Live mit Assistent sprechen"} title={liveVoice ? "Live-Gespräch beenden" : "Live mit Assistent sprechen"} onClick={liveVoice ? onStopLiveVoice : onLiveVoice}>{liveVoice ? "■" : "🗣"}</button>
    </div>
  </>;
}

function AssistantActionConfirmation({ pendingAction, busy, onConfirm, onCancel }: { pendingAction: PendingAssistantAction; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return <section className="assistant-action-confirmation" aria-live="polite"><small>RG Assistent · Bestätigung erforderlich</small><b>{pendingAction.summary}</b><p>Die Änderung wird erst gespeichert, wenn du sie ausdrücklich bestätigst.</p><div><button disabled={busy} onClick={onConfirm}>{busy ? "Wird gespeichert …" : "Ausführen"}</button><button className="outline" disabled={busy} onClick={onCancel}>Nicht ausführen</button></div></section>;
}

function urlBase64ToUint8Array(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - normalized.length % 4) % 4);
  const decoded = atob(`${normalized}${padding}`);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function PushSettings() {
  const [setup, setSetup] = useState<PushSetup | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const load = async () => {
    const response = await fetch("/api/push");
    const data = await response.json().catch(() => ({})) as PushSetup;
    if (!response.ok) return setStatus(data.error ?? "Benachrichtigungen konnten nicht geladen werden.");
    setSetup(data);
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.register("/sw.js").catch(() => null);
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) setEndpoint(subscription.endpoint);
    }
  };

  useEffect(() => { void load(); }, []);

  const activate = async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setStatus("Dieser Browser unterstützt keine Push-Benachrichtigungen.");
    if (!setup?.configured || !setup.publicKey) return setStatus("Der sichere Push-Versand wird noch eingerichtet.");
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setStatus("Bitte erlaube Benachrichtigungen für RG Group in den Geräteeinstellungen.");
      const registration = await navigator.serviceWorker.register("/sw.js");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(setup.publicKey).buffer });
      const response = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "subscribe", subscription: subscription.toJSON() }) });
      const data = await response.json().catch(() => ({})) as PushSetup;
      if (!response.ok) return setStatus(data.error ?? "Die Benachrichtigungen konnten nicht aktiviert werden.");
      setEndpoint(subscription.endpoint);
      setSetup((current) => current ? { ...current, ...data, subscribed: true } : data);
      setStatus("Benachrichtigungen sind für dieses Gerät aktiviert.");
    } catch {
      setStatus("Die Push-Freigabe wurde nicht abgeschlossen. Bitte prüfe Mikrofon- und Benachrichtigungsrechte im Browser.");
    } finally { setBusy(false); }
  };

  const savePreferences = async (preferences: Pick<PushSetup, "chatEnabled" | "taskEnabled" | "sound" | "vibration">) => {
    if (!endpoint) return void activate();
    setBusy(true);
    try {
      const response = await fetch("/api/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preferences", endpoint, ...preferences }),
      });
      const data = await response.json().catch(() => ({})) as PushSetup;
      if (!response.ok) return setStatus(data.error ?? "Die Einstellung konnte nicht gespeichert werden.");
      setSetup((current) => current ? { ...current, ...data } : data);
      setStatus("Benachrichtigungseinstellung gespeichert.");
    } finally { setBusy(false); }
  };

  const deactivate = async () => {
    setBusy(true);
    try {
      if (endpoint) await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unsubscribe", endpoint }) });
      if ("serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.ready.catch(() => null);
        await registration?.pushManager.getSubscription().then((subscription) => subscription?.unsubscribe());
      }
      setEndpoint("");
      setSetup((current) => current ? { ...current, subscribed: false } : current);
      setStatus("Benachrichtigungen sind auf diesem Gerät ausgeschaltet.");
    } finally { setBusy(false); }
  };

  const update = (next: Partial<Pick<PushSetup, "chatEnabled" | "taskEnabled" | "sound" | "vibration">>) => {
    if (!setup) return;
    void savePreferences({
      chatEnabled: next.chatEnabled ?? setup.chatEnabled,
      taskEnabled: next.taskEnabled ?? setup.taskEnabled,
      sound: next.sound ?? setup.sound,
      vibration: next.vibration ?? setup.vibration,
    });
  };

  return <Card title="Benachrichtigungen"><p>Nur neue Chatnachrichten, zugewiesene Aufgaben und fällige Erinnerungen werden gemeldet. Es gibt keine Test- oder Werbebenachrichtigungen; auf dem Sperrbildschirm stehen keine vertraulichen Details.</p>{setup?.subscribed ? <div className="push-settings"><label><input type="checkbox" checked={setup.chatEnabled} disabled={busy} onChange={(event) => update({ chatEnabled: event.target.checked })} /> Chat</label><label><input type="checkbox" checked={setup.taskEnabled} disabled={busy} onChange={(event) => update({ taskEnabled: event.target.checked })} /> Aufgaben & Erinnerungen</label><label><input type="checkbox" checked={setup.sound} disabled={busy} onChange={(event) => update({ sound: event.target.checked })} /> Ton</label><label><input type="checkbox" checked={setup.vibration} disabled={busy} onChange={(event) => update({ vibration: event.target.checked })} /> Vibration</label><button className="outline" disabled={busy} onClick={() => void deactivate()}>Auf diesem Gerät ausschalten</button></div> : <button disabled={busy || !setup?.configured} onClick={() => void activate()}>{busy ? "Wird aktiviert …" : "Benachrichtigungen aktivieren"}</button>}{status ? <small className="push-status">{status}</small> : null}{setup && !setup.configured ? <small className="push-status">Der sichere Versand wird gerade vorbereitet.</small> : null}</Card>;
}

function LiveTeamChat({ company, contacts }: { company: Company; contacts: string[] }) {
  const [rooms, setRooms] = useState<LiveRoom[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<number | null>(null);
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("Chat wird geladen …");
  const [restrictedContacts, setRestrictedContacts] = useState<string[] | undefined>();

  const loadRooms = async () => {
    const response = await fetch("/api/chat/rooms");
    const data = await response.json().catch(() => ({})) as { rooms?: LiveRoom[]; restrictedContacts?: string[]; error?: string };
    if (!response.ok) return setStatus(data.error ?? "Bitte zuerst anmelden.");
    const nextRooms = data.rooms ?? [];
    setRooms(nextRooms);
    setRestrictedContacts(data.restrictedContacts);
    setActiveRoomId((current) => current && nextRooms.some((room) => room.id === current) ? current : nextRooms.find((room) => room.kind === "group" && room.company === company)?.id ?? nextRooms[0]?.id ?? null);
    setStatus("");
  };

  const loadMessages = async (roomId: number) => {
    const response = await fetch(`/api/chat/messages?roomId=${roomId}`);
    const data = await response.json().catch(() => ({})) as { messages?: LiveMessage[]; error?: string };
    if (!response.ok) return setStatus(data.error ?? "Chat konnte nicht geladen werden.");
    setMessages(data.messages ?? []);
  };

  useEffect(() => {
    void loadRooms();
    const interval = window.setInterval(() => void loadRooms(), 5000);
    return () => window.clearInterval(interval);
  }, [company]);
  useEffect(() => {
    if (!activeRoomId) return;
    void loadMessages(activeRoomId);
    const interval = window.setInterval(() => void loadMessages(activeRoomId), 5000);
    return () => window.clearInterval(interval);
  }, [activeRoomId]);

  const sendLiveMessage = async () => {
    if (!activeRoomId || sending || (!text.trim() && !attachment)) return;
    setSending(true);
    setStatus("");
    try {
      const form = new FormData();
      form.append("roomId", String(activeRoomId));
      form.append("body", text.trim());
      if (attachment) form.append("attachment", attachment);
      const response = await fetch("/api/chat/messages", { method: "POST", body: form });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) return setStatus(data.error ?? "Nachricht konnte nicht gesendet werden.");
      setText("");
      setAttachment(null);
      await loadMessages(activeRoomId);
      await loadRooms();
    } catch {
      setStatus("Die Nachricht konnte gerade nicht gesendet werden. Bitte versuche es noch einmal.");
    } finally {
      setSending(false);
    }
  };

  const openPrivateChat = async (name: string) => {
    const response = await fetch("/api/chat/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetUsername: name }) });
    const data = await response.json().catch(() => ({})) as { room?: LiveRoom; error?: string };
    if (!response.ok || !data.room) return setStatus(data.error ?? "Privater Chat konnte nicht geöffnet werden.");
    await loadRooms();
    setActiveRoomId(data.room.id);
  };

  const activeRoom = rooms.find((room) => room.id === activeRoomId);
  const groupRoom = rooms.find((room) => room.kind === "group" && room.company === company);
  const visibleContacts = restrictedContacts ?? contacts;
  const attachmentUrl = (messageId: number) => `/api/chat/attachment?messageId=${messageId}`;
  const chatCard = activeRoomId ? <Card title={activeRoom?.kind === "private" ? `Privater Chat · ${activeRoom.name}` : "Firmenchat"}><div className="chat-tabs">{groupRoom && <button className={activeRoomId === groupRoom.id ? "active" : "outline"} onClick={() => setActiveRoomId(groupRoom.id)}>Firmenchat{groupRoom.unreadCount ? <i className="unread-badge" aria-label="Neue Nachricht" /> : null}</button>}{rooms.filter((room) => room.kind === "private").map((room) => <button className={activeRoomId === room.id ? "active" : "outline"} onClick={() => setActiveRoomId(room.id)} key={room.id}>🔒 {room.name}{room.unreadCount ? <i className="unread-badge" aria-label="Neue Nachricht" /> : null}</button>)}</div><p className="hint">{activeRoom?.kind === "private" ? "Privat – nur die Beteiligten sehen diesen Verlauf." : "Öffentlich – alle Mitarbeitenden dieser Firma können den Verlauf sehen."}</p>{status ? <p className="auth-error">{status}</p> : <><div className="messages live-messages">{messages.length ? messages.map((item) => <article className="chat-message" key={item.id}><p><b>{item.author}</b> <small>({formatChatTimestamp(item.createdAt)})</small>{item.body ? `: ${item.body}` : ""}{item.isOwn && <span className="read-receipts" title={item.seenBy?.length ? `Gelesen von: ${item.seenBy.join(", ")}` : "Gesendet, noch nicht gelesen"}><i>✓</i>{item.seenBy?.map((name) => <i key={name} style={{ color: receiptColor(name) }} title={`${name} hat gelesen`}>✓</i>)}</span>}</p>{item.attachment ? <div className="chat-media">{item.attachment.type.startsWith("image/") ? <img src={attachmentUrl(item.id)} alt={`Gesendet von ${item.author}: ${item.attachment.name}`} /> : item.attachment.type.startsWith("video/") ? <video controls preload="metadata" src={attachmentUrl(item.id)} /> : null}<a href={attachmentUrl(item.id)} target="_blank" rel="noreferrer">{item.attachment.type.startsWith("video/") ? "🎬" : "📷"} {item.attachment.name}</a></div> : null}</article>) : <p className="hint">Noch keine Nachrichten.</p>}</div>{attachment ? <div className="pending-chat-file"><span>{attachment.type.startsWith("video/") ? "🎬" : "📷"} {attachment.name}</span><button className="outline" onClick={() => setAttachment(null)}>Entfernen</button></div> : null}<div className="composer chat-composer"><input value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void sendLiveMessage()} placeholder="Nachricht schreiben …"/><button className="send-icon" aria-label="Nachricht senden" title="Senden" onClick={() => void sendLiveMessage()}>✉</button><label className="attachment-button chat-upload" aria-label="Foto oder Video mit Kamera aufnehmen" title="Kamera"><span>📷</span><input type="file" accept="image/*,video/*" capture="environment" onChange={(event) => setAttachment(event.target.files?.[0] ?? null)} /></label><label className="attachment-button chat-upload" aria-label="Foto oder Video auswählen" title="Foto oder Video auswählen"><span>📎</span><input type="file" accept="image/*,video/*" onChange={(event) => setAttachment(event.target.files?.[0] ?? null)} /></label></div></>}</Card> : null;
  return <section className="grid two live-chat-grid">{chatCard}<div className="stack"><Card title="Nachricht an Kollege">{visibleContacts.map((person) => { const room = rooms.find((item) => item.kind === "private" && item.name === person); return <button className="chat-contact" key={person} onClick={() => void openPrivateChat(person)}><b>{person}{room?.unreadCount ? <i className="unread-badge" aria-label="Neue Nachricht" /> : null}</b><span>Privat schreiben</span></button>; })}</Card><PushSettings /></div></section>;
}

function AdminHome({ messages, value, onChange, onSend, onLiveVoice, onStopLiveVoice, liveVoice, liveVoiceStatus, pendingAction, confirmingAction, onConfirmAction, onCancelAction, toast, weather }: { messages: AssistantChatMessage[]; value: string; onChange: (value: string) => void; onSend: () => void; onLiveVoice: () => void; onStopLiveVoice: () => void; liveVoice: boolean; liveVoiceStatus: string; pendingAction: PendingAssistantAction | null; confirmingAction: boolean; onConfirmAction: () => void; onCancelAction: () => void; toast: (text: string) => void; weather: WeatherInfo }) {
  const reminders = [
    { date: "29.07.", text: "Keine erkannte Frist", detail: "Neue Fristen aus Belegen erscheinen hier automatisch." },
    { date: "30.07.", text: "Keine erkannte Frist", detail: "Zahlungs- und Abgabefristen werden hervorgehoben." },
    { date: "31.07.", text: "Keine erkannte Frist", detail: "Unklare Dokumente gehen zuerst an dich zur Prüfung." },
  ];
  return <section className="stack admin-home">{pendingAction ? <AssistantActionConfirmation pendingAction={pendingAction} busy={confirmingAction} onConfirm={onConfirmAction} onCancel={onCancelAction} /> : null}<section className="admin-welcome"><div><small>Dein persönlicher Admin-Assistent</small><h2>Hallo Robert</h2><p>Hier sprichst du direkt mit deinem Assistenten und sendest Text, Bilder oder Dateien.</p><AssistantMessageList messages={messages}/><div className="composer assistant-composer"><input value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onSend()} placeholder="Schreibe, was ich für dich erledigen soll …"/><label className="attachment-button" aria-label="Foto aufnehmen oder auswählen" title="Foto">🖼<input type="file" accept="image/*" capture="environment" onChange={(e) => { if (e.target.files?.[0]) toast(`„${e.target.files[0].name}“ als Foto ausgewählt.`); }}/></label><label className="attachment-button" aria-label="Datei auswählen" title="Datei">📎<input type="file" accept="video/*,.pdf,.doc,.docx,.xls,.xlsx" onChange={(e) => { if (e.target.files?.[0]) toast(`„${e.target.files[0].name}“ als Datei ausgewählt.`); }}/></label><button className="send-icon" aria-label="Nachricht senden" title="Senden" onClick={onSend}>✉</button></div><button className={`voice-button ${liveVoice ? "live-stop" : ""}`} aria-label={liveVoice ? "Live-Gespräch beenden" : "Live mit Assistent sprechen"} title={liveVoice ? "Live-Gespräch beenden" : "Live mit Assistent sprechen"} onClick={liveVoice ? onStopLiveVoice : onLiveVoice}>{liveVoice ? "■" : "🎙"}</button><p className="assistant-caption">{liveVoiceStatus || "Für Belege kannst du hier hochladen oder den getrennten Beleg-Upload im jeweiligen Firmenbereich verwenden."}</p></div><div className="weather-card"><span>{weather.icon}</span><div><b>Trier · heute {weather.live && "· live"}</b><strong>{weather.status}{weather.temperature !== "—" && ` · ${weather.temperature}`}</strong><p className="weather-note">{weather.note}</p></div></div></section><Card title="Morgenbriefing"><div className="briefing-grid"><div><b>E-Mails</b><strong>2 offene Antworten</strong><span>Wichtige Mails und Rückfragen erscheinen hier.</span></div><div><b>Lieferungen</b><strong>1 angekündigte Lieferung</strong><span>Wareneingang und Termine für morgen.</span></div><div><b>Prioritäten</b><strong>3 Punkte prüfen</strong><span>Fristen, Reservierungen und Aufgaben.</span></div></div><p className="hint">Noch Vorschau: Nach der sicheren Yahoo- und Kalender-Verbindung erstellt dein Assistent dieses Briefing jeden Morgen automatisch aus E-Mails, Lieferungen, Terminen und offenen Aufgaben.</p><button className="plain" onClick={() => toast("Die sichere Yahoo-Anbindung kommt als nächster Admin-Schritt. Zugangsdaten werden nie im Chat eingegeben.")}>E-Mail-Anbindung vorbereiten</button></Card><Card title="Wichtige Erinnerungen · nächste 3 Tage"><div className="deadline-strip">{reminders.map((reminder) => <div className="deadline-day" key={reminder.date}><b>{reminder.date}</b><strong>{reminder.text}</strong><span>{reminder.detail}</span></div>)}</div><p className="hint">Nach dem später ausdrücklich freigegebenen Dropbox-Import liest die App Zahlungsfristen, Abgabefristen und Deadlines aus jedem geprüften Dokument und zeigt sie hier nach Datum an.</p></Card><section className="grid two"><Card title="Heute im Restaurant"><div className="guest-total"><b>64</b><span>erwartete Gäste</span><small>18 Reservierungen · 2 Gruppen ab 6 Personen</small></div><button onClick={() => toast("Reservierungsplan für heute geöffnet.")}>Heutigen Plan öffnen</button></Card><Card title="Teamgefühl & Ideen"><p>Neue Ideen, Feedback und die von dir freigegebenen Coaching-Vorschläge erscheinen hier gesammelt.</p><Task text="Ideen aus dem Team prüfen" assignee="2 neue Rückmeldungen"/><button onClick={() => toast("Team-Ideen werden geöffnet.")}>Ideenkasten öffnen</button></Card></section></section>;
}

function EmployeePortal({ user }: { user: AuthenticatedUser }) {
  const [notice, setNotice] = useState("");
  const displayName = user.displayName || user.username;
  const toast = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(""), 3500); };
  const company = user.businessUnit;
  return <main className="employee-portal"><section className="portal-card"><small>RG Group · Sicherer Beleg-Upload</small><h1>Hallo {displayName}</h1><p>Du kannst hier ausschließlich einen Beleg prüfen und an die Buchhaltung senden. Nach dem Absenden ist der Beleg nur noch für Administratoren sichtbar.</p>{company ? <><div className="workspace-heading"><b>{titles[company]}</b><span>Fest aus deinem Mitarbeiterkonto übernommen</span></div><ReceiptUpload company={company} toast={toast} adminView={false} /></> : <Card title="Unternehmenszuordnung fehlt"><p>Dein Mitarbeiterkonto ist noch keinem Unternehmensbereich zugeordnet. Bitte den Administrator, Robertino’s oder City Apartments zu hinterlegen.</p></Card>}{notice ? <div className="toast">{notice}</div> : null}</section></main>;
}

function NataliePortal() {
  const [workspace, setWorkspace] = useState<"restaurant" | "apartments">("restaurant");
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const restaurant = workspace === "restaurant";
  const workName = restaurant ? "Robertino’s Vinothek & Tapasbar" : "City Apartments Trier GmbH";
  const enableNotifications = async () => {
    if (!("Notification" in window)) return globalThis.alert("Notifications are not supported by this browser.");
    if ("serviceWorker" in navigator) await navigator.serviceWorker.register("/sw.js");
    const permission = await Notification.requestPermission();
    setNotificationsEnabled(permission === "granted");
    if (permission === "granted") new Notification("RG Group", { body: "Notifications are enabled for Natalie." });
  };
  const notificationTitle = restaurant ? "RG Group · Robertino’s" : "RG Group · City Apartments";
  return <main className="employee-portal"><section className="portal-card"><small>RG Group · My workspaces</small><h1>Hello Natalie</h1><p>Good morning. Choose where you are working today. You only see tasks and tools for that workspace.</p><div className="workspace-switch" role="tablist"><button className={restaurant ? "active" : "outline"} onClick={() => setWorkspace("restaurant")}>Restaurant</button><button className={!restaurant ? "active" : "outline"} onClick={() => setWorkspace("apartments")}>City Apartments</button></div><div className="workspace-heading"><b>{workName}</b><span>{restaurant ? "Service" : "Cleaning & apartments"}</span></div><div className="weather-card"><span>☀</span><div><b>Trier weather</b><p className="weather-note">A bright day ahead — have a great shift. If it rains, don't forget your rain jacket.</p></div></div><Card title="Notifications"><button onClick={enableNotifications}>{notificationsEnabled ? "Notifications enabled" : "Enable notifications"}</button><p className="hint">Natalie chooses this once on her iPhone. Future reminders will appear under the correct workspace name.</p></Card>{restaurant ? <><Card title="My restaurant tasks"><Task text="Read today's reservations and special requests" assignee="Assigned by Robertino"/><Task text="Prepare lights, candles and guest area" assignee="Before opening"/></Card><Card title="Restaurant tools"><button onClick={() => window.alert("Today’s reservation plan opens in the live app.")}>View reservations</button><button className="outline" onClick={() => window.alert("Service checklist opens in the live app.")}>Opening checklist</button><button className="outline" onClick={() => window.alert("Team chat opens in the live app.")}>Team chat</button></Card></> : <><Card title="My apartment tasks"><Task text="Review today’s apartment schedule" assignee="Assigned by Robertino"/><Task text="Check cleaning supplies before starting" assignee="Before your shift"/></Card><Card title="Apartment tools"><button onClick={() => window.alert("Today’s apartment schedule opens in the live app.")}>View apartment schedule</button><button className="outline" onClick={() => window.alert("Cleaning checklist opens in the live app.")}>Cleaning checklist</button><button className="outline" onClick={() => window.alert("Team chat opens in the live app.")}>Team chat</button></Card></>}<Card title="My personal reminder"><button onClick={() => { if (notificationsEnabled) new Notification(notificationTitle, { body: restaurant ? "Reminder: check your reservation plan" : "Reminder: check your apartment schedule" }); else window.alert("Please enable notifications first."); }}>+ Add reminder</button><p className="hint">The notification is labelled with this workspace, so Natalie immediately knows whether it belongs to Robertino’s or City Apartments.</p><div className="notification-preview"><b>{notificationTitle}</b><span>{restaurant ? "Reminder: check your reservation plan" : "Reminder: check your apartment schedule"}</span></div></Card><Card title="Upload receipt"><p>Take a photo of a receipt or choose a PDF. It will be sent to Accounting for review.</p><button onClick={() => window.alert("Receipt upload is ready in the live app.")}>Choose photo or PDF</button></Card><p className="portal-note">This is Natalie’s private preview. Team tasks and admin information are not shown here.</p></section></main>;
}

function EmployeePreview({ name, onClose }: { name: string; onClose: () => void }) {
  const english = name === "Natalie";
  const copy = english ? {
    eyebrow: "RG Group · City Apartments Trier GmbH",
    title: "Hello Natalie",
    intro: "Good morning. Here is your personal overview for today.",
    weather: "Trier weather",
    weatherNote: "A bright day ahead — have a great shift. If it rains, don't forget your rain jacket.",
    tasks: "My tasks today",
    taskOne: "Review today's apartment schedule",
    taskTwo: "Check cleaning supplies before starting",
    reminder: "Personal reminder",
    receipt: "Upload receipt",
    receiptText: "Take a photo of a receipt or choose a PDF. It will be sent to Accounting for review.",
    close: "Back to team",
  } : {
    eyebrow: "RG Group · Mitarbeiter-Dashboard",
    title: `Hallo ${name}`,
    intro: "Schön, dass du da bist. Hier ist deine persönliche Übersicht für heute.",
    weather: "Wetter in Trier",
    weatherNote: "Ein schöner Tag – viel Freude bei der Arbeit. Bei Regen erinnert dich die App an die Regenjacke.",
    tasks: "Meine Aufgaben heute",
    taskOne: "Tagesplan prüfen",
    taskTwo: "Arbeitsbereich vorbereiten",
    reminder: "Persönliche Erinnerung",
    receipt: "Beleg hochladen",
    receiptText: "Barquittung fotografieren oder PDF auswählen. Der Beleg geht zur Prüfung an die Buchhaltung.",
    close: "Zurück zum Team",
  };
  return <div className="modal-backdrop"><div className="modal employee-preview"><button className="close" onClick={onClose}>×</button><small>{copy.eyebrow}</small><h2>{copy.title}</h2><p>{copy.intro}</p><div className="weather-card"><span>☀</span><div><b>{copy.weather}</b><p className="weather-note">{copy.weatherNote}</p></div></div><Card title={copy.tasks}><Task text={copy.taskOne} assignee={english ? "Assigned by Robertino" : "von Robertino zugeteilt"}/><Task text={copy.taskTwo} assignee={english ? "Before your shift" : "vor der Schicht"}/></Card><Card title={copy.reminder}><button onClick={() => window.alert(english ? "Personal reminder created." : "Persönliche Erinnerung erstellt.")}>{english ? "+ Add reminder" : "+ Erinnerung erstellen"}</button></Card><Card title={copy.receipt}><p>{copy.receiptText}</p><button onClick={() => window.alert(english ? "Receipt upload is ready in the live app." : "Der Beleg-Upload wird in der Live-App aktiviert.")}>{english ? "Choose photo or PDF" : "Foto oder PDF auswählen"}</button></Card><button className="outline" onClick={onClose}>{copy.close}</button></div></div>;
}

const bookingDate = (value: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
};
const bookingAmount = (cents: number | null, currency: string) => cents === null ? "Betrag wird von Lodgify nicht geliefert" : new Intl.NumberFormat("de-DE", { style: "currency", currency: currency || "EUR" }).format(cents / 100);
const retryWaitLabel = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} Min.`;

function LodgifyBookingList({ bookings, limit = 8 }: { bookings: LodgifyBooking[]; limit?: number }) {
  if (!bookings.length) return <p className="hint">Nach dem ersten Abgleich erscheinen hier die echten Buchungen aus Lodgify.</p>;
  return <div className="goal-list">{bookings.slice(0, limit).map((booking) => <div className="goal-row" key={booking.id}><b>{booking.propertyName || "Apartment"} · {booking.guestName || "Gast"}</b><span>Anreise {bookingDate(booking.checkIn)} · Abreise {bookingDate(booking.checkOut)}</span><small>{booking.status || "Status nicht übermittelt"} · {bookingAmount(booking.totalAmountCents, booking.currency)}</small></div>)}</div>;
}

function LodgifyPlan({ connection, bookings, onConnect, onSync, syncing, retrySeconds }: { connection?: IntegrationConnection; bookings: LodgifyBooking[]; onConnect: () => void; onSync: () => void; syncing: boolean; retrySeconds: number }) {
  const configured = Boolean(connection?.configured);
  const blocked = retrySeconds > 0;
  const actionLabel = syncing ? "Abgleich läuft …" : blocked ? `Erneut möglich in ${retryWaitLabel(retrySeconds)}` : "Buchungen aktualisieren";
  return <section className="grid two"><Card title="Reservierungsplan"><LodgifyBookingList bookings={bookings} /><button className="outline" disabled={!configured || syncing || blocked} onClick={onSync}>{actionLabel}</button></Card><Card title="Lodgify-Verbindung"><p>{configured ? connection?.status === "connected" ? "Lodgify ist lesend verbunden. Buchungen, Anreisen und Abreisen werden in der RG Group angezeigt." : blocked ? "Lodgify hat eine Wartezeit vorgegeben. Bis zu deren Ablauf startet die App keinen weiteren Aufruf." : "Der Schlüssel ist sicher gespeichert. Starte jetzt den ersten lesenden Buchungsabgleich." : "Verbinde Lodgify, damit echte An- und Abreisen in der RG Group erscheinen."}</p>{connection?.lastError ? <p className="callout">{connection.lastError}</p> : null}<button disabled={syncing || blocked} onClick={configured ? onSync : onConnect}>{syncing ? "Lodgify wird abgeglichen …" : blocked ? `Wartezeit ${retryWaitLabel(retrySeconds)}` : configured ? "Jetzt Buchungen abgleichen" : "Lodgify verbinden"}</button></Card></section>;
}

function Overview({ company, openLodgify, lodgify, bookings, onSyncLodgify, syncingLodgify, lodgifyRetrySeconds, openAccountCard }: { company: Company; openLodgify: () => void; lodgify?: IntegrationConnection; bookings: LodgifyBooking[]; onSyncLodgify: () => void; syncingLodgify: boolean; lodgifyRetrySeconds: number; openAccountCard: () => void }) {
  if (company === "Apartments") {
    const today = new Date().toISOString().slice(0, 10);
    const checkOutToday = bookings.filter((booking) => booking.checkOut?.slice(0, 10) === today).length;
    const connected = lodgify?.status === "connected";
    return <section className="stack"><div className="grid stats"><Metric title="Heute frei werdend" value={connected ? String(checkOutToday) : "—"}/><Metric title="Lodgify-Buchungen" value={connected ? String(bookings.length) : "—"}/><Metric title="Lodgify" value={connected ? "Live" : lodgifyRetrySeconds > 0 ? "Wartet" : "—"}/></div><Card title="City Apartments auf einen Blick"><p>{connected ? `Letzter lesender Abgleich: ${lodgify?.lastSyncedAt ? formatChatTimestamp(lodgify.lastSyncedAt) : "gerade eben"}.` : lodgifyRetrySeconds > 0 ? "Lodgify hat eine Wartezeit vorgegeben. Die App blockiert weitere Aufrufe bis zu deren Ablauf." : "Der sichere Lodgify-Schlüssel ist gespeichert. Starte den ersten lesenden Abgleich für Buchungen und Check-outs."}</p>{lodgify?.lastError ? <p className="callout">{lodgify.lastError}</p> : null}<LodgifyBookingList bookings={bookings} limit={5}/><button disabled={syncingLodgify || lodgifyRetrySeconds > 0} onClick={lodgify?.configured ? onSyncLodgify : openLodgify}>{syncingLodgify ? "Lodgify wird abgeglichen …" : lodgifyRetrySeconds > 0 ? `Erneut möglich in ${retryWaitLabel(lodgifyRetrySeconds)}` : lodgify?.configured ? "Jetzt Buchungen abgleichen" : "Lodgify verbinden"}</button></Card></section>;
  }
  if (company === "Buchhaltung") return <section className="stack"><AccountingTodos/><section className="grid two"><Card title="Monatliche Einnahmen & Ausgaben"><p>Geprüfte Belege werden nach Belegdatum und Unternehmen genau einmal den Monatsausgaben zugeordnet. Einnahmen erscheinen erst aus einer belastbaren angebundenen Quelle.</p></Card><Card title="Konto & Karte · nur Admin"><p>Banküberweisungen sowie EC-/Debit- und Kreditkartenbelege bleiben getrennt von der Barkasse.</p><button onClick={openAccountCard}>Konto & Karte öffnen</button></Card></section><Card title="Monatspaket · Juli"><p>Belege, Auswertungen und fehlende Unterlagen werden hier nach der später ausdrücklich freigegebenen Dropbox-Übernahme und den angebundenen Buchungsquellen zusammengestellt.</p></Card></section>;
  return <section className="stack"><EmployeeGreeting/><div className="grid stats"><Metric title="Heute erledigt" value="24 / 31"/><Metric title="Reservierungen heute" value="18 Personen"/><Metric title="Berichte offen" value="2"/></div><GoalPanel/><section className="grid two"><Card title="Heutige To-dos"><Task text="Terrasse und Eingangsbereich vorbereiten" assignee="Barbara"/><Task text="Reservierungsplan und Gruppen prüfen" assignee="Service"/><Task text="Mengen gegen Reservierungen prüfen" assignee="Moritz"/></Card><Card title="Teamgefühl & Coaching"><p>Wöchentliche, von dir freigegebene Coaching-Vorschläge, freiwillige Check-ins und Ideen aus dem Team.</p></Card></section></section>;
}

type TeamGoal = { id: number; scope: "day" | "week" | "month"; target: string; note: string | null; createdAt: string; createdBy: string };
function GoalPanel() {
  const [scope, setScope] = useState<TeamGoal["scope"]>("day");
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [goals, setGoals] = useState<TeamGoal[]>([]);
  const [status, setStatus] = useState("Lade Ziele …");
  const labels = { day: "Tagesziel", week: "Wochenziel", month: "Monatsziel" };
  const load = async () => { const response = await fetch("/api/goals?company=Restaurant"); const data = await response.json().catch(() => ({})) as { goals?: TeamGoal[]; error?: string }; if (!response.ok) return setStatus(data.error ?? "Ziele konnten nicht geladen werden."); setGoals(data.goals ?? []); setStatus(""); };
  useEffect(() => { void load(); }, []);
  const create = async () => { if (!target.trim()) return; const response = await fetch("/api/goals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: "Restaurant", scope, target: target.trim(), note }) }); if (response.ok) { setTarget(""); setNote(""); await load(); } else setStatus("Ziel konnte nicht angelegt werden."); };
  return <Card title="Ziele für das Team"><div className="goal-tabs">{(["day", "week", "month"] as const).map((item) => <button className={scope === item ? "active" : "outline"} key={item} onClick={() => setScope(item)}>{labels[item]}</button>)}</div><div className="goal-form"><input value={target} onChange={(event) => setTarget(event.target.value)} placeholder={`${labels[scope]} · z. B. 30 Desserts oder 90 % Checklisten`} /><input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optionale Info für das Team"/><button onClick={() => void create()}>{labels[scope]} erstellen</button></div>{status ? <p className="hint">{status}</p> : <div className="goal-list">{goals.length ? goals.map((goal) => <div className="goal-row" key={goal.id}><b>{labels[goal.scope]} · {goal.target}</b><span>{goal.note || "Keine Zusatzinfo"}</span><small>Erstellt von {goal.createdBy} · {formatChatTimestamp(goal.createdAt)}</small></div>) : <p className="hint">Noch keine laufenden Ziele.</p>}</div>}</Card>;
}

type WorkRecipient = { id: number; displayName: string; role: string };
type AccountingTodo = {
  id: number;
  body: string;
  createdAt?: string;
  createdBy?: string;
  assignedUserId?: number | null;
  assignedTo?: string;
  dueAt?: string | null;
  completedAt?: string;
  completedBy?: string;
};
function AccountingTodos() {
  const [open, setOpen] = useState<AccountingTodo[]>([]);
  const [completed, setCompleted] = useState<AccountingTodo[]>([]);
  const [recipients, setRecipients] = useState<WorkRecipient[]>([]);
  const [newTodo, setNewTodo] = useState("");
  const [assignedUserId, setAssignedUserId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [showCompleted, setShowCompleted] = useState(false);
  const [status, setStatus] = useState("Lade To-dos …");
  const load = async () => {
    const response = await fetch("/api/accounting/todos");
    const data = await response.json().catch(() => ({})) as { open?: AccountingTodo[]; completed?: AccountingTodo[]; recipients?: WorkRecipient[]; error?: string };
    if (!response.ok) return setStatus(data.error ?? "To-dos konnten nicht geladen werden.");
    setOpen(data.open ?? []); setCompleted(data.completed ?? []); setRecipients(data.recipients ?? []); setStatus("");
  };
  useEffect(() => { void load(); }, []);
  const create = async () => {
    if (!newTodo.trim()) return;
    const response = await fetch("/api/accounting/todos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        body: newTodo.trim(),
        assignedUserId: assignedUserId ? Number(assignedUserId) : null,
        dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      }),
    });
    const data = await response.json().catch(() => ({})) as { error?: string };
    if (response.ok) { setNewTodo(""); setDueAt(""); await load(); } else setStatus(data.error ?? "To-do konnte nicht angelegt werden.");
  };
  const complete = async (id: number) => {
    const response = await fetch("/api/accounting/todos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id }) });
    if (response.ok) await load(); else setStatus("To-do konnte nicht abgeschlossen werden.");
  };
  return <Card title="Offene Aufgaben">{status ? <p className="hint">{status}</p> : <>{open.length ? <div className="todo-list">{open.map((todo) => <div className="todo-row" key={todo.id}><button className="todo-check" title="Als erledigt markieren" onClick={() => void complete(todo.id)}>✓</button><div><b>{todo.body}</b><small>{todo.assignedTo ?? "Buchhaltungsteam"}{todo.dueAt ? ` · fällig ${formatChatTimestamp(todo.dueAt)}` : ""}</small><small>Erstellt: {todo.createdAt && formatChatTimestamp(todo.createdAt)} · {todo.createdBy}</small></div></div>)}</div> : <p className="hint">Keine offenen Aufgaben.</p>}<div className="work-form"><input value={newTodo} onChange={(event) => setNewTodo(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void create()} placeholder="Neue Aufgabe für Buchhaltung …"/><select value={assignedUserId} onChange={(event) => setAssignedUserId(event.target.value)}><option value="">Buchhaltungsteam</option>{recipients.map((recipient) => <option value={recipient.id} key={recipient.id}>{recipient.displayName}</option>)}</select><input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} aria-label="Optionale Fälligkeit"/><button onClick={() => void create()}>Aufgabe anlegen</button></div><p className="hint">Eine neue Aufgabe meldet die App nur den zuständigen Personen. Bei einer Fälligkeit folgt höchstens eine weitere Erinnerung.</p><button className="outline completed-button" onClick={() => setShowCompleted((value) => !value)}>Erledigte Aufgaben {showCompleted ? "ausblenden" : "anzeigen"}</button>{showCompleted && <div className="todo-list completed-list">{completed.length ? completed.map((todo) => <div className="todo-row" key={todo.id}><span className="todo-check done">✓</span><div><b>{todo.body}</b><small>Erledigt von {todo.completedBy} · {todo.completedAt && formatChatTimestamp(todo.completedAt)}</small></div></div>) : <p className="hint">Noch keine erledigten Aufgaben.</p>}</div>}</>}</Card>;
}

type ReminderItem = {
  id: number;
  body: string;
  recipientUserId: number;
  recipientName: string;
  dueAt: string;
};
function ReminderPanel() {
  const [open, setOpen] = useState<ReminderItem[]>([]);
  const [recipients, setRecipients] = useState<WorkRecipient[]>([]);
  const [body, setBody] = useState("");
  const [recipientUserId, setRecipientUserId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [status, setStatus] = useState("Lade Erinnerungen …");
  const load = async () => {
    const response = await fetch("/api/reminders");
    const data = await response.json().catch(() => ({})) as { open?: ReminderItem[]; recipients?: WorkRecipient[]; currentUserId?: number; error?: string };
    if (!response.ok) return setStatus(data.error ?? "Erinnerungen konnten nicht geladen werden.");
    setOpen(data.open ?? []);
    setRecipients(data.recipients ?? []);
    setRecipientUserId((current) => current || (data.currentUserId ? String(data.currentUserId) : ""));
    setStatus("");
  };
  useEffect(() => { void load(); }, []);
  const create = async () => {
    if (!body.trim() || !recipientUserId || !dueAt) return setStatus("Bitte Text, Person und Zeitpunkt vollständig angeben.");
    const response = await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", body: body.trim(), recipientUserId: Number(recipientUserId), dueAt: new Date(dueAt).toISOString() }),
    });
    const data = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) return setStatus(data.error ?? "Erinnerung konnte nicht angelegt werden.");
    setBody(""); setDueAt(""); await load();
  };
  const complete = async (id: number) => {
    const response = await fetch("/api/reminders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id }) });
    if (response.ok) await load(); else setStatus("Erinnerung konnte nicht abgeschlossen werden.");
  };
  return <Card title="Erinnerungen">{status ? <p className="hint">{status}</p> : null}{open.length ? <div className="todo-list">{open.map((reminder) => <div className="todo-row" key={reminder.id}><button className="todo-check" title="Als erledigt markieren" onClick={() => void complete(reminder.id)}>✓</button><div><b>{reminder.body}</b><small>{reminder.recipientName} · {formatChatTimestamp(reminder.dueAt)}</small></div></div>)}</div> : <p className="hint">Keine offenen Erinnerungen.</p>}<div className="work-form"><input value={body} onChange={(event) => setBody(event.target.value)} placeholder="Woran soll erinnert werden?"/><select value={recipientUserId} onChange={(event) => setRecipientUserId(event.target.value)}><option value="">Person auswählen</option>{recipients.map((recipient) => <option value={recipient.id} key={recipient.id}>{recipient.displayName}</option>)}</select><input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} aria-label="Erinnerungszeit"/><button onClick={() => void create()}>Erinnerung anlegen</button></div><p className="hint">Die ausgewählte Person erhält erst zur Fälligkeit eine neutrale Push-Meldung – keine Nachricht beim Anlegen und keine Testbenachrichtigung.</p></Card>;
}

function WorkAndReminders() {
  return <section className="stack"><section className="grid two"><AccountingTodos/><ReminderPanel/></section><PushSettings /></section>;
}
function EmployeeGreeting() { return <section className="employee-greeting"><div><small>RG Group · Administrator</small><h2>Hallo Robert</h2><p>Hier ist dein Überblick für heute: offene Aufgaben, Reservierungen und wichtige Hinweise für deine Bereiche.</p></div><div className="weather-card"><span>☀</span><div><b>Trier</b><strong>Wetterübersicht</strong><small>Live-Wetter wird nach der Verbindung automatisch aktualisiert.</small><p className="weather-note">Bei Sonnenschein: Ein schöner Tag – viel Freude bei der Arbeit. Bei Regen erinnert dich die App automatisch an die Regenjacke.</p></div></div></section>; }
function MonthlyExpenses({ openDropbox, openGetMyInvoices, integrations }: { openDropbox: () => void; openGetMyInvoices: () => void; integrations: IntegrationStatus | null }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [summary, setSummary] = useState<MonthlySummary | null>(null);
  const [status, setStatus] = useState("Monatswerte werden geladen …");
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPreviewTarget | null>(null);
  const monthName = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00`));
  const amount = (cents: number, sign: "+" | "−") => `${sign} ${new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(Math.abs(cents) / 100)}`;
  const balance = (cents: number) => `${cents >= 0 ? "+" : "−"} ${new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(Math.abs(cents) / 100)}`;
  const plainAmount = (cents: number | null | undefined) => cents === null || cents === undefined ? "—" : new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(cents / 100);
  const load = async () => {
    setStatus("Monatswerte werden geladen …");
    const response = await fetch(`/api/accounting/monthly-summary?month=${encodeURIComponent(month)}`);
    const data = await response.json().catch(() => ({})) as MonthlySummary & { error?: string };
    if (!response.ok) {
      setSummary(null);
      setStatus(data.error ?? "Die Monatsauswertung konnte nicht geladen werden.");
      return;
    }
    setSummary(data);
    setStatus("");
  };
  useEffect(() => { void load(); }, [month]);

  const companySection = (business: "Apartments" | "Restaurant", title: string) => {
    const values = summary?.businesses[business];
    const receipts = summary?.receipts.filter((receipt) => receipt.business === business) ?? [];
    const expenseCents = values?.expenseCents ?? 0;
    const source = (kind: AccountingMonthlySource["sourceKind"]) => summary?.accountingSources.find((item) => item.sourceKind === kind);
    const posSource = business === "Restaurant" ? source("pos_location_archive") : undefined;
    const sumupSales = business === "Restaurant" ? source("sumup_sales_report") : undefined;
    const sumupAccount = business === "Restaurant" ? source("sumup_account_csv") : undefined;
    return <section className="card monthly-company" key={business}>
      <h2>{title}</h2>
      <div className="monthly-flow-grid">
        <div className="monthly-flow expense-flow"><small>{monthName}-Ausgaben</small><b>{amount(expenseCents, "−")}</b><span>{values ? `${values.receiptCount} freigegebene${values.receiptCount === 1 ? "r" : ""} Beleg${values.receiptCount === 1 ? "" : "e"}` : "Quelle wird geladen"}</span><em>Quelle: geprüfte, gespeicherte Belege · jede Beleg-ID einmal</em></div>
        <div className="monthly-flow income-flow"><small>{monthName}-Einnahmen</small>{values?.incomeCents === null || values?.incomeCents === undefined ? <><strong>Noch nicht angebunden</strong><span>{business === "Apartments" ? "Lesender Lodgify-Abgleich noch nicht belastbar aktualisiert" : "Kassenbuch / verdichteter Tagesabschluss noch nicht verfügbar"}</span></> : <><b>{amount(values.incomeCents, "+")}</b><span>{values.closureCount} übernommene Tagesabschlüsse</span></>}<em>Quelle: {business === "Apartments" ? "Lodgify-Buchungen, künftig nur lesend" : "verdichtete, importierte Kassen-Tagesabschlüsse"}</em></div>
      </div>
      <div className="monthly-result"><span>Monatsergebnis vor Steuern</span>{values?.balanceCents === null || values?.balanceCents === undefined ? <b>Noch nicht berechenbar</b> : <b className={values.balanceCents >= 0 ? "positive" : "negative"}>{balance(values.balanceCents)}</b>}<small>Einnahmen minus Ausgaben · keine Aussage zum steuerlichen Gewinn</small></div>
      {business === "Restaurant" ? <section className="accounting-source-overview">
        <div className="accounting-source-title"><div><b>Kassen- und SumUp-Unterlagen</b><span>Prüfbare Juli-Quellen, getrennt von den Belegen</span></div><strong className={summary?.receiptMatchingStatus === "waiting_for_complete_receipts" ? "waiting" : "muted"}>{summary?.receiptMatchingStatus === "waiting_for_complete_receipts" ? "Belegabgleich wartet auf vollständigen Upload" : "Noch keine Kontoverlaufsquelle übernommen"}</strong></div>
        {posSource || sumupSales || sumupAccount ? <div className="accounting-source-grid">
          <article><small>Kassenberichte</small><b>{plainAmount(posSource?.grossCents)}</b><span>{posSource ? `${posSource.recordCount ?? 0} Abschlüsse · ${posSource.auxiliaryCount ?? 0} leere Berichte nicht gezählt` : "Noch nicht übernommen"}</span><dl><div><dt>Barumsatz</dt><dd>{plainAmount(posSource?.cashCents)}</dd></div><div><dt>EC/Karte</dt><dd>{plainAmount(posSource?.cardCents)}</dd></div><div><dt>Externe Zahlungen</dt><dd>{plainAmount(posSource?.externalCents)}</dd></div><div><dt>Gutscheine</dt><dd>{plainAmount(posSource?.voucherCents)}</dd></div><div><dt>Trinkgeld separat</dt><dd>{plainAmount(posSource?.tipsCents)}</dd></div></dl></article>
          <article><small>SumUp-Umsatzbericht</small><b>{plainAmount(sumupSales?.grossCents)}</b><span>{sumupSales ? `${sumupSales.recordCount ?? 0} Kartentransaktionen · Trinkgeld ${plainAmount(sumupSales.tipsCents)}` : "Noch nicht übernommen"}</span><p>Eigenständige SumUp-Quelle; wird nicht zusätzlich zum Kassenumsatz addiert.</p></article>
          <article><small>SumUp-Kontoverlauf</small><b>{plainAmount(sumupAccount?.closingBalanceCents)}</b><span>{sumupAccount ? `${sumupAccount.recordCount ?? 0} Bewegungen · Endbestand` : "Noch nicht übernommen"}</span><dl><div><dt>Anfang</dt><dd>{plainAmount(sumupAccount?.openingBalanceCents)}</dd></div><div><dt>Gutschriften</dt><dd>{plainAmount(sumupAccount?.creditCents)}</dd></div><div><dt>davon Auszahlungen</dt><dd>{plainAmount(sumupAccount?.payoutCents)}</dd></div><div><dt>Belastungen</dt><dd>{plainAmount(sumupAccount?.debitCents)}</dd></div></dl></article>
        </div> : <p className="hint">Die geprüften Juli-Dateien sind für die kontrollierte Übernahme vorbereitet, aber noch nicht in der Live-Datenbank gespeichert.</p>}
        <p className="source-separation-note">Kassenumsatz, SumUp-Umsatzbericht und Kontobewegungen bleiben getrennte Nachweise. Nur der verdichtete Kassenumsatz fließt in die Einnahmen; dadurch entsteht keine Doppelzählung.</p>
      </section> : null}
      <div className="monthly-evidence"><b>Ausgaben-Belege</b>{receipts.length ? receipts.map((receipt) => <button className="document" key={receipt.id} onClick={() => setPreviewReceipt({ id: receipt.id, filename: receipt.filename })}><span>{receipt.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${receipt.receiptDate}T00:00:00`)) : "Datum prüfen"} · {receipt.vendor ?? receipt.filename}<small>{paymentMethodLabel(receipt.paymentMethod)} · PDF-Arbeitsfassung öffnen</small></span><strong>{amount(receipt.grossAmountCents ?? 0, "−")}</strong></button>) : <p className="hint">Keine freigegebenen Belege in diesem Monat.</p>}</div>
    </section>;
  };

  const sourceStatus = integrations?.accountingImportSource === "dropbox"
    ? "Festgelegt: Dropbox · Roh im Pott"
    : integrations?.accountingImportSource === "getmyinvoices"
      ? "Festgelegt: GetMyInvoices"
      : "Noch keine führende Quelle ausgewählt";

  return <section className="stack">
    <Card title="Monat wählen"><div className="monthly-toolbar"><label>Auswertungsmonat<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label><button className="outline" onClick={() => void load()}>Aktualisieren</button></div>{status ? <p className="hint">{status}</p> : null}</Card>
    {companySection("Apartments", "City Apartments Trier GmbH")}
    {companySection("Restaurant", "Robertino’s Vinothek & Tapasbar")}
    <Card title="Dokumentquelle"><p>{integrations?.accountingImportSource === "getmyinvoices" ? "GetMyInvoices ist als führende Buchhaltungsquelle aktiviert. Der Gesamtimport wird kontrolliert, fortsetzbar und mit Dublettenschutz ausgeführt." : integrations?.accountingImportSource === "dropbox" ? "Dropbox · Roh im Pott ist als führende Buchhaltungsquelle aktiviert. GetMyInvoices bleibt zum Schutz vor Doppelimporten gesperrt." : "Ob Dropbox oder GetMyInvoices die führende Quelle wird, wird genau einmal bewusst festgelegt, damit derselbe Beleg nicht über beide Wege doppelt einläuft."}</p><div className="document-source-choice"><article><div><small>Dropbox · Roh im Pott</small><b>{integrations?.dropbox.status === "connected" ? "Lesend verbunden" : "Vorbereitet"}</b><span>Gemeinsamer Rohordner mit exportierten und weiteren Dokumenten</span></div><button onClick={openDropbox}>Dropbox öffnen</button></article><article><div><small>GetMyInvoices · Accounts API</small><b>{integrations?.getMyInvoices.status === "connected" ? "Verbindung geprüft" : integrations?.getMyInvoices.configured ? "Schlüssel gespeichert" : "Vorbereitet"}</b><span>Strukturierte Dokumentmetadaten, Originale und Anlagen über die offizielle API</span></div><button onClick={openGetMyInvoices}>GetMyInvoices öffnen</button></article></div><p className="source-separation-note">Status: {sourceStatus}. Erst die ausdrückliche Admin-Prüfung eines einzelnen Dokuments übernimmt es in Belege und Monatsausgaben.</p></Card>
    <ReceiptPreviewModal target={previewReceipt} onClose={() => setPreviewReceipt(null)}/>
  </section>;
}

async function saveNormalizedImportedReceipt(input: {
  provider: "dropbox" | "getmyinvoices";
  documentId: number;
  sourceUrl: string;
  filename: string;
  company: AccountingCompany;
  paymentMethod: NewReceiptPaymentMethod;
  receiptDate: string;
  vendor: string;
  grossAmountCents: number;
}) {
  const sourceResponse = await fetch(input.sourceUrl, { credentials: "same-origin", cache: "no-store" });
  if (!sourceResponse.ok) throw new Error("Die geschützte Originalquelle konnte nicht für die Normalisierung geöffnet werden.");
  const sourceBlob = await sourceResponse.blob();
  const sourceFile = new File([sourceBlob], input.filename, { type: sourceBlob.type || sourceResponse.headers.get("content-type") || "application/octet-stream", lastModified: Date.now() });
  let canonical = await createCanonicalReceipt([sourceFile]);
  if (canonical.qualityStatus !== "passed") throw new Error(canonical.issues.map((issue) => issue.message).join(" ") || "Die Lesbarkeitsprüfung wurde nicht bestanden.");
  const stream = input.paymentMethod === "cash" ? "cash_expense" : "account_card";
  const extractionParams = new URLSearchParams({ action: "extract_source", company: input.company, stream, paymentMethod: input.paymentMethod, receiptKind: "business" });
  const ocrFile = canonical.ocrFile;
  const extractionResponse = await fetch(`/api/receipts?${extractionParams}`, {
    method: "POST",
    headers: {
      "Content-Type": ocrFile.type || "application/octet-stream",
      "X-Receipt-Filename": encodeURIComponent(ocrFile.name),
      "X-Receipt-Ocr-Strategy": canonical.ocrStrategy,
    },
    body: ocrFile,
  });
  const extraction = await extractionResponse.json().catch(() => ({})) as { extraction?: { ocrText?: string | null }; error?: string };
  if (!extractionResponse.ok) throw new Error(extraction.error ?? "Die OCR-Textschicht konnte nicht erzeugt werden.");
  if (!canonical.ocrTextPresent) canonical = await addOcrTextLayer(canonical, extraction.extraction?.ocrText ?? "");
  const saveParams = new URLSearchParams({ action: "save", company: input.company, stream, paymentMethod: input.paymentMethod, receiptKind: "business", receiptDate: input.receiptDate, vendor: input.vendor, grossAmountCents: String(input.grossAmountCents), importProvider: input.provider, importDocumentId: String(input.documentId) });
  const response = await fetch(`/api/receipts?${saveParams}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/pdf",
      "X-Receipt-Filename": encodeURIComponent(canonical.file.name),
      "X-Receipt-Source-Type": canonical.sourceType,
      "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n")),
      "X-Receipt-Page-Count": String(canonical.pageCount),
      "X-Receipt-Quality-Status": canonical.qualityStatus,
    },
    body: canonical.file,
  });
  const result = await response.json().catch(() => ({})) as { record?: { id: number }; error?: string };
  if (!response.ok || !result.record) throw new Error(result.error ?? "Die normalisierte Arbeitsfassung konnte nicht gespeichert werden.");
  return result.record;
}

function DropboxDocumentReview() {
  const [records, setRecords] = useState<DropboxDocumentInboxRow[]>([]);
  const [status, setStatus] = useState("Dokumentzuordnungen werden geladen …");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const response = await fetch("/api/integrations/dropbox/documents");
    const data = await response.json().catch(() => ({})) as { records?: DropboxDocumentInboxRow[]; error?: string };
    if (!response.ok) return setStatus(data.error ?? "Der Dropbox-Dokumenteingang ist noch nicht verfügbar.");
    setRecords(data.records ?? []);
    setStatus(data.records?.length ? "" : "Keine Dateien übernommen. Der Import ist weiterhin gesperrt.");
  };
  useEffect(() => { void load(); }, []);
  const startImport = async () => {
    if (busy) return;
    setBusy(true);
    setStatus("„Roh im Pott“ wird kontrolliert gelesen. Noch keine Monatsausgabe wird gebucht …");
    try {
      const response = await fetch("/api/integrations/dropbox/import", { method: "POST" });
      const data = await response.json().catch(() => ({})) as { summary?: string; error?: string; remaining?: number };
      if (!response.ok) return setStatus(data.error ?? "Der Dropbox-Rohordner konnte nicht eingelesen werden.");
      await load();
      setStatus(`${data.summary ?? "Dropbox-Vorschau aktualisiert."}${data.remaining ? ` Noch ${data.remaining} Dokumente warten auf den nächsten kontrollierten Lauf.` : ""}`);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (id: number, company: "Patisserie" | "Restaurant") => {
    const response = await fetch("/api/integrations/dropbox/documents", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "assign", id, company }),
    });
    const data = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) return setStatus(data.error ?? "Die Firmenzuordnung konnte nicht bestätigt werden.");
    await load();
  };
  return <div className="dropbox-review"><div className="dropbox-review-heading"><b>Dokumenteingang · kontrollierte Vorschau</b><button disabled={busy} onClick={() => void startImport()}>{busy ? "Rohordner wird gelesen …" : "Rohordner jetzt kontrolliert einlesen"}</button></div>{status ? <p className="hint">{status}</p> : null}{records.map((record) => <DropboxDocumentRow record={record} key={record.id} onAssign={confirm} onSaved={load} onError={setStatus} />)}</div>;
}

function DropboxDocumentRow({ record, onAssign, onSaved, onError }: { record: DropboxDocumentInboxRow; onAssign: (id: number, company: "Patisserie" | "Restaurant") => Promise<void>; onSaved: () => Promise<void>; onError: (message: string) => void }) {
  const [receiptDate, setReceiptDate] = useState(record.receiptDate ?? "");
  const [vendor, setVendor] = useState(record.vendor ?? "");
  const [grossAmount, setGrossAmount] = useState(record.grossAmountCents === null ? "" : (record.grossAmountCents / 100).toFixed(2).replace(".", ","));
  const [paymentMethod, setPaymentMethod] = useState<NewReceiptPaymentMethod | "">("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setReceiptDate(record.receiptDate ?? "");
    setVendor(record.vendor ?? "");
    setGrossAmount(record.grossAmountCents === null ? "" : (record.grossAmountCents / 100).toFixed(2).replace(".", ","));
  }, [record.id, record.receiptDate, record.vendor, record.grossAmountCents]);
  const cents = () => {
    const amount = Number(grossAmount.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", "."));
    return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
  };
  const save = async () => {
    const grossAmountCents = cents();
    if (record.assignmentStatus !== "confirmed" || !receiptDate || vendor.trim().length < 2 || grossAmountCents === null || !paymentMethod) return onError("Bitte Firma, Datum, Lieferant, Bruttobetrag und Zahlungsart vollständig prüfen.");
    setSaving(true);
    try {
      await saveNormalizedImportedReceipt({ provider: "dropbox", documentId: record.id, sourceUrl: `/api/integrations/dropbox/file?id=${record.id}`, filename: record.filename, company: record.company!, paymentMethod, receiptDate, vendor: vendor.trim(), grossAmountCents });
      await onSaved();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Das geprüfte Dropbox-Dokument konnte nicht als Beleg gespeichert werden.");
    } finally {
      setSaving(false);
    }
  };
  return <div className="dropbox-document"><div className="dropbox-document-title"><div><b>{record.filename}</b><small>{record.sourcePath}</small><small>Hochgeladen von: Systemimport</small><small>{record.assignmentReason ?? "Firmenzuordnung prüfen"}</small></div><a className="outline" href={`/api/integrations/dropbox/file?id=${record.id}`} target="_blank" rel="noreferrer">Original ansehen</a></div>{record.importedAt ? <p className="callout">Geprüft übernommen · Beleg #{record.receiptUploadId}</p> : <><div className="review-grid"><label>Unternehmen<select value={record.assignmentStatus === "confirmed" ? record.company ?? "" : ""} onChange={(event) => event.target.value && void onAssign(record.id, event.target.value as "Patisserie" | "Restaurant")}><option value="">Admin-Prüfung erforderlich</option><option value="Patisserie">Patisserie GmbH</option><option value="Restaurant">Robertino’s Vinothek & Tapasbar</option></select></label><label>Belegdatum<input type="date" value={receiptDate} onChange={(event) => setReceiptDate(event.target.value)} /></label><label>Firma / Lieferant<input value={vendor} onChange={(event) => setVendor(event.target.value)} /></label><label>Bruttobetrag in EUR<input inputMode="decimal" value={grossAmount} onChange={(event) => setGrossAmount(event.target.value)} /></label><label>Zahlungsart<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as NewReceiptPaymentMethod | "")}><option value="">Bitte auswählen</option><option value="cash">Barzahlung</option><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label></div><button disabled={saving || record.assignmentStatus !== "confirmed"} onClick={() => void save()}>{saving ? "Wird gespeichert …" : "Geprüft als Beleg speichern"}</button><p className="hint">Erst dieser Schritt übernimmt das Dokument einmalig in Belege und Monatsausgaben.</p></>}</div>;
}

function GetMyInvoicesDocumentReview() {
  const [records, setRecords] = useState<GetMyInvoicesDocumentInboxRow[]>([]);
  const [rules, setRules] = useState<CompanyAssignmentRuleRow[]>([]);
  const [progress, setProgress] = useState<GetMyInvoicesImportProgress | null>(null);
  const [counts, setCounts] = useState<GetMyInvoicesCounts>({ total: 0, reviewRequired: 0, confirmationRequired: 0, duplicates: 0, patisserie: 0, restaurant: 0, apartments: 0, attachmentsImported: 0, attachmentsExpected: 0 });
  const [status, setStatus] = useState("GetMyInvoices-Dokumenteingang wird geladen …");
  const [busy, setBusy] = useState(false);
  const [nextRunSeconds, setNextRunSeconds] = useState(0);
  const stopRequestedRef = useRef(false);

  const loadRules = async () => {
    const response = await fetch("/api/integrations/getmyinvoices/rules");
    const data = await response.json().catch(() => ({})) as { rules?: CompanyAssignmentRuleRow[] };
    if (response.ok) setRules(data.rules ?? []);
  };

  const load = async () => {
    const response = await fetch("/api/integrations/getmyinvoices/documents");
    const data = await response.json().catch(() => ({})) as { records?: GetMyInvoicesDocumentInboxRow[]; progress?: GetMyInvoicesImportProgress | null; counts?: GetMyInvoicesCounts; error?: string };
    if (!response.ok) {
      setStatus(data.error ?? "Der GetMyInvoices-Dokumenteingang ist noch nicht verfügbar.");
      return;
    }
    setRecords(data.records ?? []);
    setProgress(data.progress ?? null);
    if (data.counts) setCounts(data.counts);
    setStatus(data.records?.length ? "" : data.progress?.status !== "running" ? "Noch keine GetMyInvoices-Dokumente übernommen." : "Der GetMyInvoices-Import läuft …");
  };

  useEffect(() => { void load(); void loadRules(); }, []);
  useEffect(() => {
    if (!nextRunSeconds) return;
    const timer = window.setInterval(() => setNextRunSeconds((current) => Math.max(0, current - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [nextRunSeconds]);

  const waitForNextRun = async (seconds: number) => {
    setNextRunSeconds(seconds);
    for (let remaining = seconds; remaining > 0; remaining -= 1) {
      if (stopRequestedRef.current) break;
      await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
    }
    setNextRunSeconds(0);
  };

  const runImport = async (initialAction: "start" | "continue") => {
    if (busy) return;
    stopRequestedRef.current = false;
    setBusy(true);
    setStatus("Der vollständige, lesende GetMyInvoices-Import läuft. Monatsausgaben bleiben bis zur Einzelprüfung unverändert …");
    let action = initialAction;
    try {
      while (!stopRequestedRef.current) {
        const response = await fetch("/api/integrations/getmyinvoices/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
        const data = await response.json().catch(() => ({})) as { done?: boolean; summary?: string; error?: string; retryNotBefore?: string | null; recommendedDelaySeconds?: number; progress?: GetMyInvoicesImportProgress };
        if (data.progress) setProgress(data.progress);
        await load();
        if (!response.ok) {
          const retryAt = data.retryNotBefore ? new Date(data.retryNotBefore).getTime() : 0;
          if (response.status === 429 && retryAt > Date.now()) {
            const seconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
            setStatus(`${data.error ?? "GetMyInvoices begrenzt die Abfragen."} Automatische Fortsetzung nach der vorgegebenen Wartezeit.`);
            await waitForNextRun(seconds);
            action = "continue";
            continue;
          }
          setStatus(data.error ?? "Der GetMyInvoices-Gesamtimport konnte nicht fortgesetzt werden.");
          break;
        }
        setStatus(data.summary ?? "GetMyInvoices-Importstand aktualisiert.");
        if (data.done) break;
        await waitForNextRun(Math.max(20, data.recommendedDelaySeconds ?? 25));
        action = "continue";
      }
      if (stopRequestedRef.current) setStatus("Import pausiert. Der gespeicherte Stand kann ohne Doppelaufruf fortgesetzt werden.");
    } finally {
      setBusy(false);
      setNextRunSeconds(0);
      await load();
    }
  };

  const assign = async (id: number, company: "Patisserie" | "Restaurant" | "Apartments", learning: { learnRule: boolean; vendor: string; recipientName: string; customerReference: string; contractReference: string; recipientAddress: string; recipientVatId: string }) => {
    const response = await fetch("/api/integrations/getmyinvoices/documents", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "assign", id, company, ...learning }) });
    const data = await response.json().catch(() => ({})) as { error?: string; learning?: { message?: string } };
    if (!response.ok) return setStatus(data.error ?? "Die Firmenzuordnung konnte nicht bestätigt werden.");
    setStatus(data.learning?.message ?? "Firmenzuordnung bestätigt; Original und Anlagen liegen jetzt in der passenden Unternehmensablage.");
    await Promise.all([load(), loadRules()]);
  };

  const updateRule = async (id: number, action: "activate" | "deactivate" | "delete") => {
    if (action === "delete" && !window.confirm("Diese Lernregel aus der aktiven Verwaltung entfernen? Bereits bestätigte Belege bleiben unverändert.")) return;
    const response = await fetch("/api/integrations/getmyinvoices/rules", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) });
    const data = await response.json().catch(() => ({})) as { error?: string; summary?: string };
    setStatus(response.ok ? data.summary ?? "Lernregel aktualisiert." : data.error ?? "Die Lernregel konnte nicht aktualisiert werden.");
    if (response.ok) await loadRules();
  };

  const testRuleProtection = async () => {
    const response = await fetch("/api/integrations/getmyinvoices/rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "self_test" }) });
    const data = await response.json().catch(() => ({})) as { summary?: string };
    setStatus(data.summary ?? (response.ok ? "Schutzlogik geprüft." : "Schutzlogik konnte nicht geprüft werden."));
  };

  const folders: Array<{ key: string; title: string; note: string; filter: (record: GetMyInvoicesDocumentInboxRow) => boolean }> = [
    { key: "review", title: "Admin-Prüfung", note: "Unklare, widersprüchliche oder technisch unvollständige Dokumente", filter: (record) => !record.company || ["review_required", "download_failed", "attachment_failed"].includes(record.assignmentStatus) },
    { key: "patisserie", title: "Patisserie GmbH", note: "Eindeutig vorgeschlagene oder bestätigte Zuordnung", filter: (record) => record.company === "Patisserie" && !["download_failed", "attachment_failed"].includes(record.assignmentStatus) },
    { key: "restaurant", title: "Robertino’s Vinothek & Tapasbar", note: "Eindeutig vorgeschlagene oder bestätigte Zuordnung", filter: (record) => record.company === "Restaurant" && !["download_failed", "attachment_failed"].includes(record.assignmentStatus) },
    { key: "apartments", title: "City Apartments Trier GmbH", note: "Eindeutig vorgeschlagene oder bestätigte Zuordnung", filter: (record) => record.company === "Apartments" && !["download_failed", "attachment_failed"].includes(record.assignmentStatus) },
    { key: "duplicates", title: "Dubletten", note: "Bereits vorhandene Originale; keine zweite Ablage und keine Doppelbuchung", filter: (record) => record.assignmentStatus === "duplicate" },
  ];
  const percent = progress?.totalDocuments ? Math.min(100, Math.round((progress.processedDocuments / progress.totalDocuments) * 100)) : 0;
  const resumable = progress && !["completed", "idle"].includes(progress.status);

  return <div className="dropbox-review getmyinvoices-review">
    <div className="dropbox-review-heading"><div><b>GetMyInvoices-Gesamtimport</b><small>Fortsetzbar, gedrosselt und ohne automatische Buchung</small></div><div className="integration-actions"><button disabled={busy} onClick={() => void runImport(resumable ? "continue" : "start")}>{busy ? nextRunSeconds ? `Fortsetzung in ${nextRunSeconds} s` : "Import läuft …" : resumable ? "Gesamtimport fortsetzen" : progress?.status === "completed" ? "Bestand erneut vollständig prüfen" : "Alles vollständig übernehmen"}</button>{busy ? <button className="outline" onClick={() => { stopRequestedRef.current = true; }}>Import pausieren</button> : null}</div></div>
    {progress ? <div className="gmi-progress"><div><span style={{ width: `${percent}%` }} /></div><small>{progress.processedDocuments} von {progress.totalDocuments ?? "…"} Dokumenten verarbeitet · Seite {progress.maxPages ? Math.min(progress.currentPage, progress.maxPages) : progress.currentPage}{progress.maxPages ? ` von ${progress.maxPages}` : ""}</small></div> : null}
    <div className="gmi-counts"><span><b>{counts.total}</b> Dokumente</span><span><b>{counts.attachmentsImported}/{counts.attachmentsExpected}</b> Anlagen</span><span><b>{counts.patisserie}</b> Patisserie</span><span><b>{counts.restaurant}</b> Robertino’s</span><span><b>{counts.apartments}</b> Apartments</span><span><b>{counts.reviewRequired}</b> unklar · Admin-Prüfung</span><span><b>{counts.confirmationRequired}</b> noch zu bestätigen</span><span><b>{counts.duplicates}</b> Dubletten</span></div>
    {status ? <p className="hint">{status}</p> : null}
    <CompanyAssignmentRulesPanel rules={rules} onUpdate={updateRule} onSelfTest={testRuleProtection} />
    {folders.map((folder) => {
      const folderRecords = records.filter(folder.filter);
      return <section className="gmi-folder" key={folder.key}><div><h3>{folder.title}</h3><span>{folderRecords.length} Dokumente · {folder.note}</span></div>{folderRecords.length ? folderRecords.map((record) => <GetMyInvoicesDocumentRow record={record} key={record.id} onAssign={assign} onSaved={load} onError={setStatus} />) : <p className="hint">Diese Ablage ist leer.</p>}</section>;
    })}
  </div>;
}

function CompanyAssignmentRulesPanel({ rules, onUpdate, onSelfTest }: { rules: CompanyAssignmentRuleRow[]; onUpdate: (id: number, action: "activate" | "deactivate" | "delete") => Promise<void>; onSelfTest: () => Promise<void> }) {
  const companyLabel = (company: CompanyAssignmentRuleRow["company"]) => company === "Restaurant" ? "Robertino’s" : company === "Apartments" ? "City Apartments" : "Patisserie";
  const details = (rule: CompanyAssignmentRuleRow) => [rule.recipientRaw && `Empfänger: ${rule.recipientRaw}`, rule.customerReferenceRaw && `Kunde: ${rule.customerReferenceRaw}`, rule.contractReferenceRaw && `Vertrag/Account: ${rule.contractReferenceRaw}`, rule.recipientAddressRaw && `Adresse: ${rule.recipientAddressRaw}`, rule.recipientVatIdRaw && `USt-ID: ${rule.recipientVatIdRaw}`].filter(Boolean).join(" · ");
  return <section className="gmi-rules"><div className="gmi-rules-heading"><div><h3>Gelernte Firmenregeln</h3><span>Nur exakter Lieferant plus mindestens ein stabiles Zusatzmerkmal. Keine automatische Buchung, Zahlungsart oder Kontozuordnung.</span></div><button className="outline" onClick={() => void onSelfTest()}>Schutzlogik sicher testen</button></div>{rules.length ? <div className="gmi-rule-list">{rules.map((rule) => <article key={rule.id}><div><b>{rule.supplierRaw} → {companyLabel(rule.company)}</b><small>{details(rule) || "Nur Lieferant · Regel bleibt inaktiv"}</small><small>{rule.confidenceBasis}</small><small>Bestätigt von {rule.confirmedByName} · {new Date(rule.confirmedAt).toLocaleString("de-DE")} · {rule.matchCount} automatische Vorschläge</small><small>Herkunft: {rule.sourceProvider}{rule.sourceFilename ? ` · ${rule.sourceFilename}` : ""}</small></div><div><span className={`rule-status ${rule.status}`}>{rule.status === "active" ? "Aktiv" : rule.status === "needs_evidence" ? "Zusatzmerkmal fehlt" : "Inaktiv"}</span>{rule.status === "active" ? <button className="outline" onClick={() => void onUpdate(rule.id, "deactivate")}>Deaktivieren</button> : <button className="outline" onClick={() => void onUpdate(rule.id, "activate")}>Aktivieren</button>}<button className="outline" onClick={() => void onUpdate(rule.id, "delete")}>Löschen</button></div></article>)}</div> : <p className="hint">Noch keine Lernregel. Sie entsteht erst durch eine ausdrückliche Admin-Bestätigung mit belastbaren Merkmalen.</p>}</section>;
}

function GetMyInvoicesDocumentRow({ record, onAssign, onSaved, onError }: { record: GetMyInvoicesDocumentInboxRow; onAssign: (id: number, company: "Patisserie" | "Restaurant" | "Apartments", learning: { learnRule: boolean; vendor: string; recipientName: string; customerReference: string; contractReference: string; recipientAddress: string; recipientVatId: string }) => Promise<void>; onSaved: () => Promise<void>; onError: (message: string) => void }) {
  const [receiptDate, setReceiptDate] = useState(record.receiptDate ?? "");
  const [vendor, setVendor] = useState(record.vendor ?? "");
  const [grossAmount, setGrossAmount] = useState(record.grossAmountCents === null ? "" : (record.grossAmountCents / 100).toFixed(2).replace(".", ","));
  const [paymentMethod, setPaymentMethod] = useState<NewReceiptPaymentMethod | "">("");
  const [selectedCompany, setSelectedCompany] = useState<"Patisserie" | "Restaurant" | "Apartments" | "">(record.company ?? "");
  const [recipientName, setRecipientName] = useState(record.recipientName ?? "");
  const [customerReference, setCustomerReference] = useState(record.customerReference ?? "");
  const [contractReference, setContractReference] = useState(record.contractReference ?? "");
  const [recipientAddress, setRecipientAddress] = useState(record.recipientAddress ?? "");
  const [recipientVatId, setRecipientVatId] = useState(record.recipientVatId ?? "");
  const [showLearning, setShowLearning] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setReceiptDate(record.receiptDate ?? "");
    setVendor(record.vendor ?? "");
    setGrossAmount(record.grossAmountCents === null ? "" : (record.grossAmountCents / 100).toFixed(2).replace(".", ","));
    setSelectedCompany(record.company ?? "");
    setRecipientName(record.recipientName ?? "");
    setCustomerReference(record.customerReference ?? "");
    setContractReference(record.contractReference ?? "");
    setRecipientAddress(record.recipientAddress ?? "");
    setRecipientVatId(record.recipientVatId ?? "");
  }, [record.id, record.receiptDate, record.vendor, record.grossAmountCents, record.company, record.recipientName, record.customerReference, record.contractReference, record.recipientAddress, record.recipientVatId]);
  const cents = () => {
    const amount = Number(grossAmount.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", "."));
    return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
  };
  const save = async () => {
    const grossAmountCents = cents();
    if (record.assignmentStatus !== "confirmed" || !receiptDate || vendor.trim().length < 2 || grossAmountCents === null || !paymentMethod) return onError("Bitte Firma, Datum, Lieferant, Bruttobetrag und Zahlungsart vollständig prüfen.");
    setSaving(true);
    try {
      await saveNormalizedImportedReceipt({ provider: "getmyinvoices", documentId: record.id, sourceUrl: `/api/integrations/getmyinvoices/file?id=${record.id}`, filename: record.filename, company: record.company!, paymentMethod, receiptDate, vendor: vendor.trim(), grossAmountCents });
      await onSaved();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Das geprüfte GetMyInvoices-Dokument konnte nicht als Beleg gespeichert werden.");
    } finally { setSaving(false); }
  };
  const confirmCompany = async (learnRule: boolean) => {
    if (!selectedCompany) return onError("Bitte zuerst das richtige Unternehmen auswählen.");
    const hasStableEvidence = [recipientName, customerReference, contractReference, recipientAddress, recipientVatId].some((value) => value.trim().length >= 2);
    if (learnRule && !hasStableEvidence) {
      setShowLearning(true);
      return onError("Für eine aktive Lernregel bitte mindestens Rechnungsempfänger, Kundennummer, Vertrags-/Account-ID, Empfängeradresse oder Umsatzsteuer-ID prüfen. Der Lieferant allein reicht nicht.");
    }
    setAssigning(true);
    try {
      await onAssign(record.id, selectedCompany, { learnRule, vendor: vendor.trim(), recipientName: recipientName.trim(), customerReference: customerReference.trim(), contractReference: contractReference.trim(), recipientAddress: recipientAddress.trim(), recipientVatId: recipientVatId.trim() });
    } finally { setAssigning(false); }
  };
  const technicalFailure = ["download_failed", "attachment_failed"].includes(record.assignmentStatus);
  return <div className="dropbox-document"><div className="dropbox-document-title"><div><b>{record.filename}</b><small>{record.documentType ?? "Dokument"} · {record.externalCompanyName ?? "Aussteller nicht erkannt"}</small><small>Hochgeladen von: Systemimport</small><small>{record.assignmentReason ?? "Firmenzuordnung prüfen"}</small><small>{record.attachmentsImported} von {record.attachmentCount} Anlagen übernommen</small></div>{record.storageKey ? <a className="outline" href={`/api/integrations/getmyinvoices/file?id=${record.id}`} target="_blank" rel="noreferrer">Original ansehen</a> : null}</div>
    {record.attachments.length ? <div className="gmi-attachments"><b>Anlagen</b>{record.attachments.map((attachment) => <a key={attachment.id} href={`/api/integrations/getmyinvoices/file?id=${record.id}&attachmentId=${attachment.id}`} target="_blank" rel="noreferrer">{attachment.filename}</a>)}</div> : null}
    {record.assignmentStatus === "duplicate" ? <p className="callout">Dubletten-Schutz aktiv · nicht erneut gespeichert oder gebucht.</p> : record.importedAt ? <p className="callout">Geprüft übernommen · Beleg #{record.receiptUploadId}</p> : technicalFailure ? <p className="callout">Technische Admin-Prüfung erforderlich. Das Dokument wird nicht gebucht.</p> : <><div className="review-grid"><label>Unternehmen<select value={selectedCompany} onChange={(event) => setSelectedCompany(event.target.value as typeof selectedCompany)}><option value="">Admin-Prüfung erforderlich</option><option value="Patisserie">Patisserie GmbH</option><option value="Restaurant">Robertino’s Vinothek & Tapasbar</option><option value="Apartments">City Apartments Trier GmbH</option></select></label><label>Belegdatum<input type="date" value={receiptDate} onChange={(event) => setReceiptDate(event.target.value)} /></label><label>Firma / Lieferant<input value={vendor} onChange={(event) => setVendor(event.target.value)} /></label><label>Bruttobetrag in EUR<input inputMode="decimal" value={grossAmount} onChange={(event) => setGrossAmount(event.target.value)} /></label><label>Zahlungsart<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as NewReceiptPaymentMethod | "")}><option value="">Bitte auswählen</option><option value="cash">Barzahlung</option><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label></div><button className="plain gmi-learning-toggle" onClick={() => setShowLearning((current) => !current)}>{showLearning ? "Lernmerkmale schließen" : "Lernmerkmale für wiederkehrende Rechnungen prüfen"}</button>{showLearning ? <div className="gmi-learning-fields"><label>Rechnungsempfänger<input value={recipientName} onChange={(event) => setRecipientName(event.target.value)} placeholder="z. B. Robert Niederstedt" /></label><label>Kundennummer<input value={customerReference} onChange={(event) => setCustomerReference(event.target.value)} /></label><label>Vertrags- / Account-ID<input value={contractReference} onChange={(event) => setContractReference(event.target.value)} /></label><label>Empfängeradresse<input value={recipientAddress} onChange={(event) => setRecipientAddress(event.target.value)} /></label><label>Umsatzsteuer-ID des Empfängers<input value={recipientVatId} onChange={(event) => setRecipientVatId(event.target.value)} /></label><p className="hint">Eine aktive Regel benötigt den normalisierten Lieferanten und mindestens eines dieser stabilen Merkmale. Widersprüche gehen immer zurück in die Admin-Prüfung.</p></div> : null}<div className="gmi-confirm-actions"><button disabled={assigning || !selectedCompany} onClick={() => void confirmCompany(true)}>{assigning ? "Wird bestätigt …" : "Firma bestätigen & Regel lernen"}</button><button className="outline" disabled={assigning || !selectedCompany} onClick={() => void confirmCompany(false)}>Nur Firma bestätigen</button></div><button disabled={saving || record.assignmentStatus !== "confirmed"} onClick={() => void save()}>{saving ? "Wird gespeichert …" : "Geprüft als Beleg speichern"}</button><p className="hint">Die Lernregel schlägt künftig nur die Firma vor. Erst nach bestätigter Firma und diesem separaten Speicherschritt zählt das Dokument genau einmal als Ausgabe.</p></>}
  </div>;
}

function Assistant({ company, messages, value, onChange, onSend, onVoice, recording, transcribing, onReadLast, canReadLast, onLiveVoice, onStopLiveVoice, liveVoice, liveVoiceStatus, pendingAction, confirmingAction, onConfirmAction, onCancelAction, toast }: { company: Company; messages: AssistantChatMessage[]; value: string; onChange: (value: string) => void; onSend: () => void; onVoice: () => void; recording: boolean; transcribing: boolean; onReadLast: () => void; canReadLast: boolean; onLiveVoice: () => void; onStopLiveVoice: () => void; liveVoice: boolean; liveVoiceStatus: string; pendingAction: PendingAssistantAction | null; confirmingAction: boolean; onConfirmAction: () => void; onCancelAction: () => void; toast: (text: string) => void }) { const reminders = [{ time: "23:00", text: "Checkliste abschließen", person: "Moritz" }, { time: "17:00", text: "Reservierungsplan prüfen", person: "Natalie" }, { time: "16:30", text: "Getränkebestand kontrollieren", person: "Barbara" }]; return <section className="grid two">{pendingAction ? <AssistantActionConfirmation pendingAction={pendingAction} busy={confirmingAction} onConfirm={onConfirmAction} onCancel={onCancelAction} /> : null}<Card title="RG Assistent"><AssistantMessageList messages={messages}/><div className="composer assistant-actions"><input value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onSend()} placeholder="Schreibe, was ich für dich erledigen soll …"/><button className="send-icon" aria-label="Senden" title="Senden" onClick={onSend}>➜</button><button className="send-icon" aria-label="Sprechen" title="Sprechen" onClick={onVoice}>{recording ? "⏹" : transcribing ? "…" : "🎙"}</button><label className="send-icon recording-button" aria-label="Audioaufnahme auswählen" title="Audioaufnahme auswählen">⏺<input type="file" accept="audio/*" capture="user" onChange={(event) => event.target.files?.[0] && toast(`„${event.target.files[0].name}“ als Aufnahme ausgewählt.`)} /></label></div><div className="assistant-audio-actions"><button className="plain" onClick={liveVoice ? onStopLiveVoice : onLiveVoice}>{liveVoice ? "■ Live-Gespräch beenden" : "● Live mit Assistent sprechen"}</button><button className="plain" disabled={!canReadLast} onClick={onReadLast}>🔊 Antwort vorlesen</button></div><p className="hint">{liveVoiceStatus || (recording ? "Aufnahme läuft – tippe erneut auf das Mikrofon zum Senden." : transcribing ? "Aufnahme wird verstanden und an den Assistenten gesendet …" : "Für ein freies Gespräch: „Live mit Assistent sprechen“ antippen.")}</p></Card><Card title="Erinnerungen">{reminders.map((reminder) => <div className="reminder-row" key={reminder.person}><span style={{ background: receiptColor(reminder.person) }}/><div><b>{reminder.time} · {reminder.text}</b><small>{reminder.person}</small></div></div>)}<button onClick={() => toast("Neue Erinnerung wird im nächsten Schritt als Entwurf angelegt.")}>+ Erinnerung erstellen</button></Card></section>; }
function MyDocuments({ toast }: { toast: (text: string) => void }) { return <section className="grid two"><Card title="Meine Dokumente"><p>Hier liegen persönliche Unterlagen wie Lohnabrechnungen, Arbeitsvertrag, Bescheinigungen oder Mitteilungen vom Arbeitgeber.</p><div className="empty-documents"><b>Noch keine Dokumente vorhanden</b><span>Neue Unterlagen erscheinen automatisch, sobald du sie als Admin sicher hochlädst oder aus der Lohnbuchhaltung übernimmst.</span></div></Card><Card title="Privat & geschützt"><Task text="Nur der angemeldete Mitarbeiter sieht seine Unterlagen" assignee="kein Teamzugriff"/><Task text="Du als Admin kannst Dokumente bereitstellen" assignee="mit Nachweis"/><Task text="Öffnen und herunterladen sind möglich" assignee="in der Live-App"/><button onClick={() => toast("Dokument-Upload wird nach dem sicheren Login aktiviert.")}>Dokument bereitstellen</button></Card></section>; }

type PersonnelEntry = { name: string; role: string };
const personnel: PersonnelEntry[] = [
  { name: "Natalie Angilova", role: "Service & Apartments" },
  { name: "Jürgen Moritz", role: "Küche" },
  { name: "Barbara Giloy", role: "Service & Apartments" },
  { name: "Cremena Kirilova", role: "Apartments" },
  { name: "Carmen", role: "Apartments" },
];
function Personnel() {
  const [selected, setSelected] = useState<PersonnelEntry | null>(null);
  if (!selected) return <section className="stack"><Card title="Personal"><p>Wähle eine Person. Dieser Bereich ist nur im Buchhaltungs-Adminbereich sichtbar.</p><div className="personnel-list">{personnel.map((person) => <button className="document" key={person.name} onClick={() => setSelected(person)}><span><b>{person.name}</b><small>{person.role}</small></span><span>Öffnen</span></button>)}</div></Card></section>;
  return <section className="stack"><button className="plain" onClick={() => setSelected(null)}>← Zurück zu Personal</button><Card title={selected.name}><p className="hint">{selected.role} · Vertraulicher Personalbereich</p><div className="grid two"><Card title="Personalordner"><div className="empty-documents"><b>Noch keine Dokumente hinterlegt</b><span>Lohnabrechnungen, Vertrags- und Steuerunterlagen, Kontaktdaten sowie weitere sensible Nachweise werden nach dem sicheren Dokumenten-Upload hier verschlüsselt abgelegt.</span></div><button className="outline">Dokument sicher hinzufügen</button></Card><Card title="App-Nutzung"><div className="empty-documents"><b>Protokoll startet mit Aktivierung</b><span>Dann erscheinen hier Zeitpunkt, Bereich und Art der Nutzung. Es werden keine privaten Inhalte aus Chat oder Notizen in das Protokoll geschrieben.</span></div><button className="outline">Nutzungsprotokoll öffnen</button></Card></div><Card title="Arbeitsnotizen"><p>Hier erscheinen nur arbeitsbezogene, für die Verwaltung freigegebene Notizen. Private persönliche Notizen bleiben im eigenen Profil der Person geschützt.</p><div className="empty-documents"><b>Noch keine freigegebenen Arbeitsnotizen</b><span>Neue Einträge werden mit Person, Datum und Uhrzeit angezeigt.</span></div></Card></Card></section>;
}
type ReceiptRow = {
  id: number;
  filename: string;
  company: AccountingCompany;
  receiptDate: string | null;
  vendor: string | null;
  grossAmountCents: number | null;
  currency: string;
  extractionStatus: string;
  documentStream: ReceiptStream;
  paymentMethod: ReceiptPaymentMethod;
  receiptKind: ReceiptKind;
  reconciliationStatus: string;
  cashbookStatus: string;
  createdAt: string;
  uploadedBy: string;
};

const paymentMethodLabel = (method: string) => ({
  cash: "Barzahlung",
  bank_transfer: "Banküberweisung",
  debit_card: "EC- / Debitkarte",
  credit_card: "Visa / Kreditkarte",
  bank_account: "Banküberweisung",
  ec_card: "EC- / Debitkarte",
  visa: "Visa / Kreditkarte",
  other_card: "Visa / Kreditkarte",
  unassigned: "Unbezahlt / offen",
}[method] ?? "Unbezahlt / offen");

const editablePaymentMethod = (method: string): NewReceiptPaymentMethod | "unassigned" => ({
  cash: "cash",
  bank_transfer: "bank_transfer",
  bank_account: "bank_transfer",
  debit_card: "debit_card",
  ec_card: "debit_card",
  credit_card: "credit_card",
  visa: "credit_card",
  other_card: "credit_card",
  unassigned: "unassigned",
}[method] as NewReceiptPaymentMethod | "unassigned" | undefined ?? "unassigned");

const reconciliationStatusLabel = (status: string) => ({
  waiting_for_statement: "Wartet auf Abgleich",
  needs_review: "Beleg prüfen",
  matched: "Abgeglichen",
  not_applicable: "—",
}[status] ?? "Prüfen");

const cashbookStatusLabel = (status: string) => ({
  ready: "Bereit",
  ready_for_dry_run: "Bereit",
  needs_review: "Beleg prüfen",
  in_progress: "Übergabe läuft",
  error_review: "Fehler prüfen",
  booked: "Gebucht",
  claimed: "Vom Helfer geprüft",
  dry_run_ok: "Trockenlauf bestätigt",
  posted: "In Kasse gebucht",
  failed: "Fehler prüfen",
  not_applicable: "—",
}[status] ?? "Prüfen");

type ReceiptDraft = { receiptDate: string; vendor: string; grossAmount: string };

function ReceiptUpload({ company, toast, stream = "general", adminView = true }: { company: Company; toast: (text: string) => void; stream?: ReceiptStream; adminView?: boolean }) {
  const [receiptCompany, setReceiptCompany] = useState<Company>(company === "Buchhaltung" ? "Restaurant" : company);
  const [records, setRecords] = useState<ReceiptRow[]>([]);
  const [canViewRecords, setCanViewRecords] = useState<boolean | null>(adminView ? null : false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(adminView ? "Lade Buchhaltungs-Eingang …" : "");
  const [paymentMethod, setPaymentMethod] = useState<NewReceiptPaymentMethod | "">(adminView ? (stream === "account_card" ? "bank_transfer" : "") : "");
  const [receiptKind, setReceiptKind] = useState<ReceiptKind>("business");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const [canonicalReceipt, setCanonicalReceipt] = useState<CanonicalReceipt | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPreviewTarget | null>(null);
  const [draft, setDraft] = useState<ReceiptDraft | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const activeStream: ReceiptStream = receiptKind === "private" ? "general" : paymentMethod === "cash" ? "cash_expense" : "account_card";
  const listStream = adminView && stream === "general" ? "all" : stream;
  const isAccountCardScreen = stream === "account_card";
  const listTitle = listStream === "all" ? "Alle Belege · nach Zahlungsart getrennt" : "Konto- & Karten-Eingang · Abgleich offen";

  const load = async () => {
    const response = await fetch(`/api/receipts?stream=${encodeURIComponent(listStream)}`);
    const data = await response.json().catch(() => ({})) as { records?: ReceiptRow[]; canView?: boolean; error?: string };
    if (response.ok) {
      setRecords(data.records ?? []);
      setCanViewRecords(data.canView ?? true);
      setStatus("");
    } else if (response.status === 403) {
      setCanViewRecords(false);
      setStatus("");
    } else {
      setStatus(data.error ?? "Buchhaltungs-Eingang ist nicht erreichbar.");
    }
  };

  useEffect(() => {
    setReceiptCompany(company === "Buchhaltung" ? "Restaurant" : company);
    setPaymentMethod(adminView ? (stream === "account_card" ? "bank_transfer" : "") : "");
    setReceiptKind("business");
    setSelectedFile(null);
    setSourceFiles([]);
    setCanonicalReceipt(null);
    setDraft(null);
  }, [company, stream, adminView]);
  useEffect(() => { if (adminView) void load(); }, [listStream, adminView]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const receiptRequest = async (canonical: CanonicalReceipt, action: "extract" | "save", values?: { receiptDate: string; vendor: string; grossAmountCents: number }) => {
    if (!paymentMethod) throw new Error("Bitte wähle zuerst die Zahlungsart.");
    const params = new URLSearchParams({
      action: action === "extract" ? "extract_source" : action,
      company: receiptCompany,
      stream: activeStream,
      paymentMethod,
      receiptKind,
      ...(values ? {
        receiptDate: values.receiptDate,
        vendor: values.vendor,
        grossAmountCents: String(values.grossAmountCents),
      } : {}),
    });
    const requestFile = action === "extract" ? canonical.ocrFile : canonical.file;
    return fetch(`/api/receipts?${params.toString()}`, {
      method: "POST",
      headers: {
        "Content-Type": requestFile.type || "application/octet-stream",
        "X-Receipt-Filename": encodeURIComponent(requestFile.name),
        ...(action === "extract" ? { "X-Receipt-Ocr-Strategy": canonical.ocrStrategy } : {
          "X-Receipt-Source-Type": canonical.sourceType,
          "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n").slice(0, 1400)),
          "X-Receipt-Page-Count": String(canonical.pageCount),
          "X-Receipt-Quality-Status": canonical.qualityStatus,
        }),
        ...(action === "save" && canonical.originalSourceIds?.length ? { "X-Receipt-Original-Source-Ids": canonical.originalSourceIds.join(",") } : {}),
      },
      body: requestFile,
    });
  };

  const inspect = async (incoming: File[], append = false) => {
    if (!incoming.length || busy) return;
    if (!paymentMethod) {
      setStatus("Bitte wähle vor dem Foto oder Upload die echte Zahlungsart.");
      return;
    }
    setBusy(true);
    const nextSources = append ? [...sourceFiles, ...incoming] : incoming;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSelectedFile(null);
    setCanonicalReceipt(null);
    setDraft(null);
    setStatus(`${nextSources.length} Seite${nextSources.length === 1 ? "" : "n"} werden lokal zugeschnitten; OCR liest die hochwertige Originalquelle …`);
    try {
      let canonical = await createCanonicalReceipt(nextSources);
      setSourceFiles(nextSources);
      setCanonicalReceipt(canonical);
      setSelectedFile(canonical.file);
      setPreviewUrl(URL.createObjectURL(canonical.file));
      setStatus("Originalquelle wird ausgelesen – noch nicht gespeichert …");
      const response = await receiptRequest(canonical, "extract");
      const data = await response.json().catch(() => ({})) as { extraction?: { receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; ocrText?: string | null }; error?: string };
      if (!response.ok) throw new Error(data.error ?? `Auslesung fehlgeschlagen (Servercode ${response.status}).`);
      if (!canonical.ocrTextPresent) {
        canonical = await addOcrTextLayer(canonical, data.extraction?.ocrText ?? "");
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setCanonicalReceipt(canonical);
        setSelectedFile(canonical.file);
        setPreviewUrl(URL.createObjectURL(canonical.file));
      }
      setDraft({
        receiptDate: data.extraction?.receiptDate ?? "",
        vendor: data.extraction?.vendor ?? "",
        grossAmount: data.extraction?.grossAmountCents == null ? "" : (data.extraction.grossAmountCents / 100).toFixed(2).replace(".", ","),
      });
      setStatus(canonical.qualityStatus === "passed"
        ? "Bitte Datum, Firma/Lieferant und Bruttobetrag prüfen. Gespeichert wird erst nach deiner Bestätigung."
        : "OCR-Prüfdaten wurden trotz Scanwarnung ermittelt. Bitte Vorschau prüfen; Speicherung bleibt bis zu einem lesbaren neuen Scan gesperrt.");
    } catch (error) {
      setPreviewUrl(null);
      setSelectedFile(null);
      setCanonicalReceipt(null);
      setSourceFiles([]);
      setStatus(error instanceof Error ? error.message : "Auslesung fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  };

  const grossAmountCents = (value: string) => {
    const normalized = value.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
    const amount = Number(normalized);
    return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
  };
  const resetDraft = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSelectedFile(null);
    setSourceFiles([]);
    setCanonicalReceipt(null);
    setDraft(null);
    setStatus("");
    if (cameraInput.current) cameraInput.current.value = "";
    if (fileInput.current) fileInput.current.value = "";
  };
  const save = async () => {
    if (!selectedFile || !canonicalReceipt || canonicalReceipt.qualityStatus !== "passed" || !draft || busy) return;
    const cents = grossAmountCents(draft.grossAmount);
    if (!draft.receiptDate || draft.vendor.trim().length < 2 || cents === null) {
      setStatus("Bitte Datum, Firma/Lieferant und Bruttobetrag vollständig prüfen.");
      return;
    }
    setBusy(true);
    setStatus("Geprüfter Beleg wird jetzt sicher gespeichert …");
    try {
      const stagedCanonical = await stageOriginalReceiptSources(canonicalReceipt, sourceFiles);
      setCanonicalReceipt(stagedCanonical);
      const response = await receiptRequest(stagedCanonical, "save", {
        receiptDate: draft.receiptDate,
        vendor: draft.vendor.trim(),
        grossAmountCents: cents,
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Der geprüfte Beleg konnte nicht gespeichert werden.");
      toast(adminView ? (paymentMethod === "cash" ? "Barbeleg geprüft und in die Kassen-Warteschlange übernommen." : `${paymentMethodLabel(paymentMethod)}: Beleg geprüft und getrennt gespeichert.`) : "Beleg erfolgreich an die Buchhaltung gesendet.");
      resetDraft();
      if (adminView) await load();
      else {
        setPaymentMethod("");
        setStatus("Beleg erfolgreich gesendet. Das Formular wurde zurückgesetzt.");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Speichern fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  };
  const changePaymentMethod = async (id: number, nextPaymentMethod: NewReceiptPaymentMethod | "unassigned") => {
    if (!adminView || busy) return;
    setBusy(true);
    setStatus("Zahlungsart und Buchhaltungszuordnung werden aktualisiert …");
    try {
      const response = await fetch("/api/receipts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, paymentMethod: nextPaymentMethod }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Die Zahlungsart konnte nicht geändert werden.");
      toast(nextPaymentMethod === "unassigned" ? "Der Beleg ist jetzt als Unbezahlt / offen markiert." : `${paymentMethodLabel(nextPaymentMethod)} wurde dem Beleg zugeordnet.`);
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Die Zahlungsart konnte nicht geändert werden.");
    } finally {
      setBusy(false);
    }
  };
  const changeReceiptKind = async (id: number, nextReceiptKind: ReceiptKind) => {
    if (!adminView || busy) return;
    setBusy(true);
    setStatus("Art und betriebliche Zuordnung werden aktualisiert …");
    try {
      const response = await fetch("/api/receipts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, receiptKind: nextReceiptKind }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Die Art konnte nicht geändert werden.");
      toast(nextReceiptKind === "private" ? "Beleg als Privat markiert und aus allen betrieblichen Auswertungen entfernt." : "Beleg als Geschäftlich markiert.");
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Die Art konnte nicht geändert werden.");
    } finally {
      setBusy(false);
    }
  };
  const deleteReceipt = async (record: ReceiptRow) => {
    if (!adminView || busy) return;
    const amountLabel = money(record.grossAmountCents, record.currency);
    if (!window.confirm(`Beleg wirklich unwiderruflich löschen?\n\n${record.filename}\nBetrag: ${amountLabel}\n\nGebuchte, zugeordnete oder importierte Belege werden serverseitig geschützt.`)) return;
    setBusy(true);
    setStatus("Löschschutz und Referenzen werden geprüft …");
    try {
      const response = await fetch("/api/receipts", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: record.id, filename: record.filename, grossAmountCents: record.grossAmountCents }) });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Der Beleg konnte nicht gelöscht werden.");
      toast(`„${record.filename}“ wurde kontrolliert gelöscht.`);
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Der Beleg konnte nicht gelöscht werden.");
    } finally {
      setBusy(false);
    }
  };

  const money = (cents: number | null, currency: string) => cents === null ? "Prüfen" : new Intl.NumberFormat("de-DE", { style: "currency", currency }).format(cents / 100);
  const recordStatus = (record: ReceiptRow) => {
    if (record.receiptKind === "private") return "Privat · nicht betrieblich";
    if (editablePaymentMethod(record.paymentMethod) === "unassigned") return "Unbezahlt / offen";
    if (record.extractionStatus !== "complete") return "Prüfung offen";
    if (record.documentStream === "account_card") return reconciliationStatusLabel(record.reconciliationStatus);
    if (record.documentStream === "cash_expense") return cashbookStatusLabel(record.cashbookStatus);
    return "Ausgelesen";
  };
  const infoText = isAccountCardScreen
    ? "Wähle Banküberweisung, EC-/Debitkarte oder Visa/Kreditkarte. Diese Belege bleiben sicher vom Kassenbuch getrennt."
    : adminView
      ? "Wähle die echte Zahlungsart. Nur Barzahlung gelangt in die Kassen-Warteschlange; Bank- und Kartenbelege bleiben im getrennten Abgleich."
      : "Wähle, ob der Beleg bar, mit EC-/Debitkarte oder Kreditkarte bezahlt wurde. Firma und Art werden sicher aus deinem Mitarbeiterkonto übernommen.";

  return <section className="stack">
    {adminView && stream === "general" ? <BulkReceiptUpload initialCompany={company} toast={toast} onComplete={load} /> : null}
    <section className="grid two">
      <Card title={isAccountCardScreen ? "Bank- oder Kartenbeleg hochladen" : "Beleg hochladen und prüfen"}>
        <p>{infoText}</p>
        <div className="review-grid">
          {adminView
            ? <label>Ordner / Firma<select value={receiptCompany} onChange={(event) => setReceiptCompany(event.target.value as Company)} disabled={busy || Boolean(selectedFile)}>{(Object.keys(titles) as Company[]).map((item) => <option value={item} key={item}>{titles[item]}</option>)}</select></label>
            : <label>Arbeitsbereich<input value={titles[receiptCompany]} disabled readOnly /></label>}
          {adminView
            ? <label>Art<select value={receiptKind} onChange={(event) => setReceiptKind(event.target.value as ReceiptKind)} disabled={busy || Boolean(selectedFile)}><option value="business">Geschäftlich</option><option value="private">Privat</option></select></label>
            : <label>Art<input value="Geschäftlich · fest vorgegeben" disabled readOnly /></label>}
          {adminView
            ? <label>Zahlungsart<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as NewReceiptPaymentMethod | "")} disabled={busy || Boolean(selectedFile)}><option value="">Bitte auswählen</option>{!isAccountCardScreen ? <option value="cash">Barzahlung</option> : null}<option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label>
            : <label>Zahlungsart<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as NewReceiptPaymentMethod | "")} disabled={busy || Boolean(selectedFile)}><option value="">Bitte auswählen</option><option value="cash">Barzahlung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Kreditkarte</option></select></label>}
        </div>
        <input ref={cameraInput} className="file-input" type="file" accept="image/jpeg,image/png,image/heic,image/heif,image/webp,.jpg,.jpeg,.png,.heic,.heif,.webp" capture="environment" onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void inspect(files, sourceFiles.length > 0); }} />
        <input ref={fileInput} className="file-input" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,image/webp,application/pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.pdf" onChange={(event) => void inspect(Array.from(event.target.files ?? []), false)} />
        <div className="upload-actions"><button disabled={busy || !paymentMethod || canonicalReceipt?.sourceType === "existing_pdf"} onClick={() => cameraInput.current?.click()}>{sourceFiles.length ? "📷 Weitere Seite scannen" : "📷 Beleg scannen"}</button><button className="outline" disabled={busy || !paymentMethod} onClick={() => fileInput.current?.click()}>{selectedFile ? "📎 Auswahl ersetzen" : "📎 Bilder oder PDF auswählen"}</button></div>
        <p className="hint">{status || "OCR liest die hochwertige Originaldatei; gespeichert wird eine kontrastschonende Graustufen-PDF erst nach deiner Prüfung."}</p>
      </Card>
      {adminView
        ? <Card title="Sichere Zuordnung"><Task text="Barzahlung" assignee="nur diese Belege gehen in die Kasse"/><Task text="Banküberweisung" assignee="getrennter Bankabgleich"/><Task text="EC- / Debitkarte" assignee="getrennter Kartenabgleich"/><Task text="Visa / Kreditkarte" assignee="getrennter Kreditkartenabgleich"/><p className="hint">Nur Administratoren dürfen die Zahlungsart auswählen oder nachträglich ändern.</p></Card>
        : <Card title="Sicher an Buchhaltung senden"><Task text="Unternehmen" assignee="aus deinem Konto fest übernommen"/><Task text="Art Geschäftlich" assignee="nicht änderbar"/><Task text="Zahlungsart" assignee="Bar, EC/Debit oder Kreditkarte"/><p className="hint">Nach dem Absenden kannst du den Beleg weder sehen, öffnen, ändern noch löschen.</p></Card>}
    </section>
    {selectedFile && canonicalReceipt ? <Card title="Scanner-Vorschau vor Speicherung"><p><b>{selectedFile.name}</b> · {canonicalReceipt.pageCount} Seite{canonicalReceipt.pageCount === 1 ? "" : "n"} · kontrastschonende Graustufen-PDF · OCR aus hochwertiger Originalquelle · noch nicht gespeichert</p>{previewUrl ? <div className="local-receipt-preview"><object data={previewUrl} type="application/pdf" aria-label={`Lokale PDF-Vorschau ${selectedFile.name}`}/></div> : null}{canonicalReceipt.issues.length ? <div className="scan-quality-warning"><b>Speicherung gesperrt: Scan bitte wiederholen</b>{canonicalReceipt.issues.map((issue, index) => <span key={`${issue.code}-${index}`}>{issue.message}</span>)}</div> : <p className="scan-quality-ok">✓ Lesbarkeitsgate und OCR-Textschicht bestanden · Arbeitsfassung und Originalquelle bleiben getrennt geschützt.</p>}{draft ? <><div className="review-grid receipt-review"><label>Datum auf Beleg<input type="date" value={draft.receiptDate} disabled={busy} onChange={(event) => setDraft({ ...draft, receiptDate: event.target.value })}/></label><label>Firma / Lieferant<input value={draft.vendor} disabled={busy} onChange={(event) => setDraft({ ...draft, vendor: event.target.value })} placeholder="Geschäft oder Firma"/></label><label>Bruttobetrag in EUR<input inputMode="decimal" value={draft.grossAmount} disabled={busy} onChange={(event) => setDraft({ ...draft, grossAmount: event.target.value })} placeholder="0,00"/></label><label>Art<input value={receiptKind === "business" ? "Geschäftlich" : "Privat"} disabled readOnly/></label><label>Zahlungsart<input value={paymentMethodLabel(paymentMethod)} disabled readOnly/></label></div><div className="upload-actions"><button disabled={busy || canonicalReceipt.qualityStatus !== "passed"} onClick={() => void save()}>{busy ? "Wird gespeichert …" : "Geprüft speichern"}</button><button className="outline" disabled={busy} onClick={resetDraft}>Abbrechen</button></div></> : <div className="upload-actions"><button className="outline" disabled={busy} onClick={resetDraft}>Scan verwerfen</button></div>}</Card> : null}
    {canViewRecords !== false ? <Card title={listTitle}>{records.length ? <div className="receipt-table"><div className={`receipt-row receipt-head ${listStream === "all" ? "receipt-row-actions" : ""}`}><span>Belegdatum</span><span>Firma / Lieferant</span><span>Brutto</span><span>Zahlungsart / Art</span><span>Status</span>{listStream === "all" ? <span>Aktion</span> : null}</div>{records.map((record) => <div className={`receipt-row ${listStream === "all" ? "receipt-row-actions" : ""}`} key={record.id}><span>{record.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${record.receiptDate}T00:00:00`)) : "Prüfen"}<small>{record.filename}</small></span><span>{record.vendor ?? "Prüfen"}<small>{accountingCompanyLabel(record.company)}<br/>Hochgeladen von: {record.uploadedBy}</small></span><span>{money(record.grossAmountCents, record.currency)}</span><span><select aria-label={`Zahlungsart für ${record.filename}`} value={editablePaymentMethod(record.paymentMethod)} disabled={busy} onChange={(event) => void changePaymentMethod(record.id, event.target.value as NewReceiptPaymentMethod | "unassigned")}><option value="unassigned">Unbezahlt / offen</option><option value="cash">Barzahlung</option><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select><select aria-label={`Art für ${record.filename}`} value={record.receiptKind} disabled={busy} onChange={(event) => void changeReceiptKind(record.id, event.target.value as ReceiptKind)}><option value="business">Geschäftlich</option><option value="private">Privat</option></select></span><span>{recordStatus(record)}</span>{listStream === "all" ? <span className="row-actions"><button className="outline" disabled={busy} onClick={() => setPreviewReceipt({ id: record.id, filename: record.filename })}>Original / PDF</button><button className="danger-button" disabled={busy} onClick={() => void deleteReceipt(record)}>Löschen</button></span> : null}</div>)}</div> : <p className="hint">Noch keine Belege in diesem Eingang.</p>}</Card> : null}
    <ReceiptPreviewModal target={previewReceipt} onClose={() => setPreviewReceipt(null)}/>
  </section>;
}

type AccountCardReceipt = ReceiptRow;
type AccountCardTransaction = {
  id: number;
  bookingDate: string;
  reference: string;
  amountCents: number;
  currency: string;
  direction: string;
  matchingStatus: string;
  matchState: "matched" | "proposed" | "unique_candidate" | "ambiguous" | "missing_receipt";
  matchedReceipt: AccountCardReceipt | null;
  candidateReceipts: AccountCardReceipt[];
};
type AccountCardData = {
  transactions: AccountCardTransaction[];
  receipts: AccountCardReceipt[];
  sources: Array<{ id: number; month: string; filename: string; recordCount: number | null; status: string; importedAt: string | null }>;
  counts: { totalTransactions: number; relevantPayments: number; matched: number; open: number; uploadedReceipts: number };
};

function AccountCardReconciliationLegacy({ toast }: { toast: (text: string) => void }) {
  const [data, setData] = useState<AccountCardData | null>(null);
  const [status, setStatus] = useState("Lade Konto- und Kartenabgleich …");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<AccountCardTransaction | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const [canonicalReceipt, setCanonicalReceipt] = useState<CanonicalReceipt | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPreviewTarget | null>(null);
  const [draft, setDraft] = useState<ReceiptDraft | null>(null);
  const [company, setCompany] = useState<Company>("Restaurant");
  const [paymentMethod, setPaymentMethod] = useState<Exclude<NewReceiptPaymentMethod, "cash">>("bank_transfer");
  const fileInput = useRef<HTMLInputElement>(null);
  const load = async () => {
    const response = await fetch("/api/accounting/account-card");
    const next = await response.json().catch(() => ({})) as AccountCardData & { error?: string };
    if (!response.ok) return setStatus(next.error ?? "Konto- und Kartenabgleich ist nicht erreichbar.");
    setData(next);
    setStatus("");
  };
  useEffect(() => { void load(); }, []);
  const money = (cents: number | null, currency = "EUR", signed = false) => cents === null ? "Prüfen" : new Intl.NumberFormat("de-DE", { style: "currency", currency, signDisplay: signed ? "always" : "auto" }).format(cents / 100);
  const centsFromDraft = (value: string) => {
    const normalized = value.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", ".");
    const amount = Number(normalized);
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
  };
  const resetUpload = () => {
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    setTarget(null);
    setSelectedFile(null);
    setSourceFiles([]);
    setCanonicalReceipt(null);
    setLocalPreviewUrl(null);
    setDraft(null);
    if (fileInput.current) fileInput.current.value = "";
  };
  const startUpload = (transaction: AccountCardTransaction) => {
    setTarget(transaction);
    setSelectedFile(null);
    setSourceFiles([]);
    setCanonicalReceipt(null);
    setDraft(null);
    window.setTimeout(() => fileInput.current?.click(), 0);
  };
  const inspect = async (files: File[]) => {
    if (!files.length || !target || busy) return;
    setBusy(true);
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    setSelectedFile(null); setCanonicalReceipt(null); setLocalPreviewUrl(null); setDraft(null);
    setStatus("Belegseiten werden lokal aufbereitet; OCR liest die hochwertige Originalquelle …");
    try {
      let canonical = await createCanonicalReceipt(files);
      setSourceFiles(files);
      setSelectedFile(canonical.file); setCanonicalReceipt(canonical); setLocalPreviewUrl(URL.createObjectURL(canonical.file));
      const params = new URLSearchParams({ action: "extract_source", company, stream: "account_card", paymentMethod, targetTransactionId: String(target.id) });
      const response = await fetch(`/api/receipts?${params}`, { method: "POST", headers: { "Content-Type": canonical.ocrFile.type || "application/octet-stream", "X-Receipt-Filename": encodeURIComponent(canonical.ocrFile.name), "X-Receipt-Ocr-Strategy": canonical.ocrStrategy }, body: canonical.ocrFile });
      const result = await response.json().catch(() => ({})) as { extraction?: { receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; ocrText?: string | null }; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Der Beleg konnte nicht ausgelesen werden.");
      if (!canonical.ocrTextPresent) {
        canonical = await addOcrTextLayer(canonical, result.extraction?.ocrText ?? "");
        setSelectedFile(canonical.file);
        setCanonicalReceipt(canonical);
        setLocalPreviewUrl((current) => { if (current) URL.revokeObjectURL(current); return URL.createObjectURL(canonical.file); });
      }
      setDraft({ receiptDate: result.extraction?.receiptDate ?? "", vendor: result.extraction?.vendor ?? "", grossAmount: result.extraction?.grossAmountCents == null ? "" : (result.extraction.grossAmountCents / 100).toFixed(2).replace(".", ",") });
      setStatus(canonical.qualityStatus === "passed" ? "OCR-Daten prüfen. Die offene SumUp-Zeile verschwindet erst nach erfolgreicher Speicherung und eindeutiger Verknüpfung." : "OCR-Prüfdaten wurden trotz Scanwarnung ermittelt; Speicherung bleibt bis zu einem lesbaren neuen Scan gesperrt.");
    } catch (error) {
      setSelectedFile(null);
      setCanonicalReceipt(null);
      setStatus(error instanceof Error ? error.message : "Auslesung fehlgeschlagen.");
    } finally { setBusy(false); }
  };
  const saveTargetedReceipt = async () => {
    if (!target || !selectedFile || !canonicalReceipt || canonicalReceipt.qualityStatus !== "passed" || !draft || busy) return;
    const grossAmountCents = centsFromDraft(draft.grossAmount);
    if (!draft.receiptDate || draft.vendor.trim().length < 2 || grossAmountCents === null) return setStatus("Datum, Firma/Lieferant und Bruttobetrag müssen vollständig geprüft sein.");
    setBusy(true);
    setStatus("Beleg und eindeutige SumUp-Verknüpfung werden gemeinsam validiert …");
    try {
      const stagedCanonical = await stageOriginalReceiptSources(canonicalReceipt, sourceFiles);
      setCanonicalReceipt(stagedCanonical);
      setSelectedFile(stagedCanonical.file);
      const params = new URLSearchParams({ action: "save", company, stream: "account_card", paymentMethod, receiptKind: "business", targetTransactionId: String(target.id), receiptDate: draft.receiptDate, vendor: draft.vendor.trim(), grossAmountCents: String(grossAmountCents) });
      const response = await fetch(`/api/receipts?${params}`, { method: "POST", headers: { "Content-Type": "application/pdf", "X-Receipt-Filename": encodeURIComponent(stagedCanonical.file.name), "X-Receipt-Source-Type": stagedCanonical.sourceType, "X-Receipt-Source-Filenames": encodeURIComponent(stagedCanonical.sourceFilenames.join("\n").slice(0, 1400)), "X-Receipt-Page-Count": String(stagedCanonical.pageCount), "X-Receipt-Quality-Status": stagedCanonical.qualityStatus, "X-Receipt-Original-Source-Ids": stagedCanonical.originalSourceIds?.join(",") ?? "" }, body: stagedCanonical.file });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Beleg und SumUp-Zeile konnten nicht verknüpft werden.");
      toast("Beleg geprüft und eindeutig zugeordnet. Es wurde keine Buchung ausgelöst.");
      resetUpload();
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Speichern fehlgeschlagen. Die offene Zeile bleibt sichtbar.");
    } finally { setBusy(false); }
  };
  const confirmUniqueMatch = async (transaction: AccountCardTransaction) => {
    const receipt = transaction.candidateReceipts[0];
    if (!receipt || busy || !window.confirm(`Eindeutige Zuordnung bestätigen?\n\n${transaction.reference}\n${money(transaction.amountCents, transaction.currency)}\n↔ ${receipt.filename}\n${money(receipt.grossAmountCents, receipt.currency)}\n\nDies ist nur ein Kontomatch und keine Buchung.`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/accounting/account-card", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm_match", transactionId: transaction.id, receiptId: receipt.id }) });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Die Zuordnung konnte nicht bestätigt werden.");
      toast("Transaktion und Beleg sind zugeordnet; keine Buchung wurde ausgelöst.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Zuordnung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const transactionState = (transaction: AccountCardTransaction) => transaction.matchState === "matched" ? "✓ zugeordnet" : transaction.matchState === "unique_candidate" ? "Eindeutiger Vorschlag" : transaction.matchState === "ambiguous" ? "Mehrfachtreffer · Admin-Prüfung" : transaction.matchState === "proposed" ? "Vorschlag prüfen" : "Beleg fehlt";
  const receiptState = (receiptId: number) => {
    if (data?.transactions.some((transaction) => transaction.matchState === "matched" && transaction.matchedReceipt?.id === receiptId)) return "✓ zugeordnet";
    if (data?.transactions.some((transaction) => transaction.candidateReceipts.some((receipt) => receipt.id === receiptId))) return "Zuordnung prüfen";
    return "Noch nicht zugeordnet";
  };
  const openTransactions = data?.transactions.filter((transaction) => transaction.matchState !== "matched") ?? [];

  return <section className="stack account-card-workspace">
    <input ref={fileInput} className="file-input" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,image/webp,application/pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.pdf" onChange={(event) => void inspect(Array.from(event.target.files ?? []))}/>
    <Card title="SumUp-Kontoauszüge und Transaktionen">
      {status ? <p className="hint">{status}</p> : null}
      {data?.sources.length ? <div className="source-row"><b>{data.sources[0].filename}</b><span>{data.sources[0].recordCount ?? data.counts.totalTransactions} Bewegungen · {data.sources[0].month} · Quelle {data.sources[0].status}</span></div> : <p className="callout"><b>Noch keine SumUp-Kontoverlaufsquelle live vorhanden.</b><br/>Die früher genannten 126 Bewegungen wurden nicht in diese Live-Datenbank importiert. Es werden keine Platzhaltertransaktionen angezeigt.</p>}
      {data?.transactions.length ? <div className="account-match-list">{data.transactions.map((transaction) => <article className="account-match-row" key={transaction.id}><div><b>{new Intl.DateTimeFormat("de-DE").format(new Date(`${transaction.bookingDate}T00:00:00`))} · {transaction.reference}</b><small>SumUp · {transaction.direction}</small></div><strong>{money(transaction.amountCents, transaction.currency, true)}</strong><span className={`match-state ${transaction.matchState}`}>{transactionState(transaction)}</span>{transaction.matchState === "unique_candidate" ? <button disabled={busy} onClick={() => void confirmUniqueMatch(transaction)}>Zuordnung bestätigen</button> : null}</article>)}</div> : <p className="hint">Keine echten SumUp-Transaktionen vorhanden.</p>}
    </Card>
    <Card title="Hochgeladene Bank-, EC- und Kreditkartenbelege">
      {data?.receipts.length ? <div className="account-match-list">{data.receipts.map((receipt) => <article className="account-match-row" key={receipt.id}><div><b>{receipt.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${receipt.receiptDate}T00:00:00`)) : "Datum prüfen"} · {receipt.vendor ?? receipt.filename}</b><small>{receipt.filename} · {paymentMethodLabel(receipt.paymentMethod)}</small><small>Hochgeladen von: {receipt.uploadedBy}</small></div><strong>{money(receipt.grossAmountCents, receipt.currency)}</strong><span className="match-state">{receiptState(receipt.id)}</span><button className="outline" onClick={() => setPreviewReceipt({ id: receipt.id, filename: receipt.filename })}>Original / PDF</button></article>)}</div> : <p className="hint">Noch keine Bank- oder Kartenbelege hochgeladen.</p>}
    </Card>
    <Card title="Bitte fehlende Belege hochladen">
      {data?.sources.length === 0 ? <p className="hint">Diese Liste wird erst mit echten SumUp-Kontobewegungen befüllt. Die Uploadstrecke ist vorbereitet; es werden keine fehlenden Zahlungen erfunden.</p> : openTransactions.length ? <div className="account-match-list">{openTransactions.map((transaction) => <article className="account-match-row missing-receipt" key={transaction.id}><div><b>{new Intl.DateTimeFormat("de-DE").format(new Date(`${transaction.bookingDate}T00:00:00`))} · {transaction.reference}</b><small>Quelle: SumUp-Kontoverlauf · {transactionState(transaction)}</small>{transaction.matchState === "ambiguous" ? <small>{transaction.candidateReceipts.map((receipt) => receipt.filename).join(" · ")}</small> : null}</div><strong>{money(transaction.amountCents, transaction.currency, true)}</strong>{transaction.matchState === "unique_candidate" ? <button disabled={busy} onClick={() => void confirmUniqueMatch(transaction)}>Eindeutigen Beleg zuordnen</button> : transaction.matchState === "ambiguous" ? <button className="outline" disabled>Admin-Prüfung erforderlich</button> : <button disabled={busy} onClick={() => startUpload(transaction)}>Beleg hochladen</button>}</article>)}</div> : <p className="callout">✓ Alle kontorelevanten Zahlungen sind eindeutig zugeordnet.</p>}
    </Card>
    {target ? <Card title="Beleg gezielt an SumUp-Transaktion binden"><div className="source-row"><b>{target.reference}</b><span>{target.bookingDate} · {money(target.amountCents, target.currency, true)}</span></div><div className="review-grid"><label>Ordner / Firma<select value={company} disabled={busy} onChange={(event) => setCompany(event.target.value as Company)}><option value="Restaurant">Robertino’s Vinothek & Tapasbar</option><option value="Apartments">City Apartments Trier GmbH</option><option value="Buchhaltung">Buchhaltung</option></select></label><label>Zahlungsart<select value={paymentMethod} disabled={busy} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label>{draft ? <><label>Datum auf Beleg<input type="date" value={draft.receiptDate} disabled={busy} onChange={(event) => setDraft({ ...draft, receiptDate: event.target.value })}/></label><label>Firma / Lieferant<input value={draft.vendor} disabled={busy} onChange={(event) => setDraft({ ...draft, vendor: event.target.value })}/></label><label>Bruttobetrag in EUR<input inputMode="decimal" value={draft.grossAmount} disabled={busy} onChange={(event) => setDraft({ ...draft, grossAmount: event.target.value })}/></label></> : null}</div>{selectedFile ? <><p className="hint">{selectedFile.name} · {canonicalReceipt?.pageCount ?? 0} Seite(n) · noch nicht gespeichert</p>{localPreviewUrl ? <div className="local-receipt-preview"><object data={localPreviewUrl} type="application/pdf" aria-label="Lokale PDF-Vorschau"/></div> : null}</> : null}<div className="upload-actions">{draft ? <button disabled={busy || canonicalReceipt?.qualityStatus !== "passed"} onClick={() => void saveTargetedReceipt()}>Geprüft speichern & eindeutig zuordnen</button> : <button disabled={busy} onClick={() => fileInput.current?.click()}>Datei erneut auswählen</button>}<button className="outline" disabled={busy} onClick={resetUpload}>Abbrechen</button></div><p className="hint">Abbruch, Qualitäts-/OCR-Fehler oder uneindeutige Werte lassen die Zahlung in „Bitte fehlende Belege hochladen“ sichtbar.</p></Card> : null}
    <ReceiptPreviewModal target={previewReceipt} onClose={() => setPreviewReceipt(null)}/>
  </section>;
}

type AccountCompany = "Restaurant" | "Apartments";
type AccountDocumentKind = "account_statement" | "credit_card_statement" | "online_transfer_document";
type AccountCardDocument = { id: string; company: AccountCompany; documentKind: AccountDocumentKind; filename: string; documentDate: string | null; periodStart: string | null; periodEnd: string | null; description: string; extractionStatus: string; canonicalPageCount: number; uploaderDisplayNameSnapshot: string; createdAt: string };
type AccountConnector = { provider: string; label: string; status: string; configured: boolean; externalSyncEnabled: boolean; message: string; accountLabel: string | null; lastSyncedAt: string | null; retryNotBefore: string | null; lastError: string | null };
type AccountCompanyData = {
  company: AccountCompany;
  connector: AccountConnector;
  transactions: AccountCardTransaction[];
  cardReceipts: AccountCardReceipt[];
  transferReceipts: AccountCardReceipt[];
  documents: AccountCardDocument[];
  sources: Array<{ id: number; month: string; sourceKind: string; filename: string; recordCount: number | null; status: string; importedAt: string | null }>;
  counts: { totalTransactions: number; relevantPayments: number; matched: number; open: number; cardReceipts: number; transferReceipts: number; documents: number };
};
type AccountDocumentDraft = { documentDate: string; periodStart: string; periodEnd: string; description: string };

const accountCompanyNames: Record<AccountCompany, string> = { Restaurant: "Robertino’s Vinothek & Tapasbar", Apartments: "City Apartments Trier GmbH" };
const accountDocumentNames: Record<AccountDocumentKind, string> = { account_statement: "Kontoauszug", credit_card_statement: "Kreditkartenabrechnung", online_transfer_document: "Weiteres Online-/Überweisungsdokument" };

function AccountCardReconciliation({ toast }: { toast: (text: string) => void }) {
  const [company, setCompany] = useState<AccountCompany>("Restaurant");
  const [companyChosen, setCompanyChosen] = useState(false);
  const [data, setData] = useState<AccountCompanyData | null>(null);
  const [status, setStatus] = useState("Bitte zuerst ein Unternehmen auswählen.");
  const [busy, setBusy] = useState(false);
  const [showSumUpDialog, setShowSumUpDialog] = useState(false);
  const [sumUpApiKey, setSumUpApiKey] = useState("");
  const [target, setTarget] = useState<AccountCardTransaction | null>(null);
  const [targetFiles, setTargetFiles] = useState<File[]>([]);
  const [targetCanonical, setTargetCanonical] = useState<CanonicalReceipt | null>(null);
  const [targetPreviewUrl, setTargetPreviewUrl] = useState<string | null>(null);
  const [targetDraft, setTargetDraft] = useState<ReceiptDraft | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<Exclude<NewReceiptPaymentMethod, "cash">>("debit_card");
  const [documentKind, setDocumentKind] = useState<AccountDocumentKind | null>(null);
  const [documentFiles, setDocumentFiles] = useState<File[]>([]);
  const [documentCanonical, setDocumentCanonical] = useState<CanonicalReceipt | null>(null);
  const [documentPreviewUrl, setDocumentPreviewUrl] = useState<string | null>(null);
  const [documentDraft, setDocumentDraft] = useState<AccountDocumentDraft | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPreviewTarget | null>(null);
  const [previewDocument, setPreviewDocument] = useState<AccountDocumentPreviewTarget | null>(null);
  const targetFileInput = useRef<HTMLInputElement>(null);
  const documentFileInput = useRef<HTMLInputElement>(null);

  const load = async (selectedCompany = company) => {
    const response = await fetch(`/api/accounting/account-card?company=${encodeURIComponent(selectedCompany)}`, { credentials: "same-origin", cache: "no-store" });
    const next = await response.json().catch(() => ({})) as AccountCompanyData & { error?: string };
    if (!response.ok) return setStatus(next.error ?? "Konto & Karte ist nicht erreichbar.");
    if (next.company !== selectedCompany) return setStatus("Die Serverantwort passt nicht zum gewählten Unternehmen.");
    setData(next);
    setStatus("");
  };
  useEffect(() => {
    if (!companyChosen) return;
    setData(null); setStatus("Lade firmenspezifischen Konto- und Kartenbereich …"); void load(company);
  }, [company, companyChosen]);

  const money = (cents: number | null, currency = "EUR", signed = false) => cents === null ? "Prüfen" : new Intl.NumberFormat("de-DE", { style: "currency", currency, signDisplay: signed ? "always" : "auto" }).format(cents / 100);
  const centsFromDraft = (value: string) => {
    const amount = Number(value.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", "."));
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
  };
  const clearTarget = () => {
    if (targetPreviewUrl) URL.revokeObjectURL(targetPreviewUrl);
    setTarget(null); setTargetFiles([]); setTargetCanonical(null); setTargetPreviewUrl(null); setTargetDraft(null);
    if (targetFileInput.current) targetFileInput.current.value = "";
  };
  const clearDocument = () => {
    if (documentPreviewUrl) URL.revokeObjectURL(documentPreviewUrl);
    setDocumentKind(null); setDocumentFiles([]); setDocumentCanonical(null); setDocumentPreviewUrl(null); setDocumentDraft(null);
    if (documentFileInput.current) documentFileInput.current.value = "";
  };
  const chooseCompany = (next: AccountCompany) => {
    if (busy) return;
    clearTarget(); clearDocument(); setCompany(next); setCompanyChosen(true);
  };

  const runSumUpAction = async (action: "connect_sumup" | "sync_sumup" | "disconnect_sumup") => {
    if (busy || company !== "Restaurant") return;
    if (action === "connect_sumup" && sumUpApiKey.trim().length < 20) return setStatus("Bitte den vollständigen geheimen SumUp API-Key eingeben.");
    if (action === "disconnect_sumup" && !window.confirm("SumUp für Robertino’s wirklich trennen? Bereits gelesene Buchhaltungsdaten bleiben erhalten.")) return;
    const apiKey = action === "connect_sumup" ? sumUpApiKey.trim() : undefined;
    if (action === "connect_sumup") setSumUpApiKey("");
    setBusy(true);
    setStatus(action === "connect_sumup" ? "SumUp-Key wird serverseitig lesend geprüft …" : action === "sync_sumup" ? "SumUp-Transaktionen werden nur lesend abgeglichen …" : "SumUp-Verbindung wird getrennt …");
    try {
      const response = await fetch("/api/accounting/connections", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-RG-CSRF": "same-origin" },
        body: JSON.stringify({ company, action, ...(apiKey ? { apiKey } : {}) }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string; summary?: string };
      if (!response.ok) throw new Error(result.error ?? "Die SumUp-Aktion ist fehlgeschlagen.");
      if (action === "connect_sumup") setShowSumUpDialog(false);
      toast(result.summary ?? "SumUp-Status aktualisiert.");
      await load("Restaurant");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Die SumUp-Aktion ist fehlgeschlagen."); }
    finally { setBusy(false); }
  };

  const startTargetUpload = (transaction: AccountCardTransaction) => {
    clearDocument(); clearTarget(); setTarget(transaction);
    window.setTimeout(() => targetFileInput.current?.click(), 0);
  };
  const inspectTarget = async (files: File[]) => {
    if (!files.length || !target || busy) return;
    setBusy(true); setStatus("Beleg wird lokal als kanonisches Schwarz-Weiß-PDF vorbereitet …");
    try {
      let canonical = await createCanonicalReceipt(files);
      setTargetFiles(files); setTargetCanonical(canonical); setTargetPreviewUrl(URL.createObjectURL(canonical.file));
      if (canonical.qualityStatus !== "passed") return setStatus(canonical.issues.map((issue) => issue.message).join(" "));
      const params = new URLSearchParams({ action: "extract", company, stream: "account_card", paymentMethod, targetTransactionId: String(target.id) });
      const response = await fetch(`/api/receipts?${params}`, { method: "POST", headers: { "Content-Type": "application/pdf", "X-Receipt-Filename": encodeURIComponent(canonical.file.name), "X-Receipt-Source-Type": canonical.sourceType, "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n").slice(0, 1400)), "X-Receipt-Page-Count": String(canonical.pageCount), "X-Receipt-Quality-Status": canonical.qualityStatus }, body: canonical.file });
      const result = await response.json().catch(() => ({})) as { extraction?: { receiptDate: string | null; vendor: string | null; grossAmountCents: number | null; ocrText?: string | null }; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Der Beleg konnte nicht ausgelesen werden.");
      if (!canonical.ocrTextPresent) canonical = await addOcrTextLayer(canonical, result.extraction?.ocrText ?? "");
      setTargetCanonical(canonical); setTargetPreviewUrl((current) => { if (current) URL.revokeObjectURL(current); return URL.createObjectURL(canonical.file); });
      setTargetDraft({ receiptDate: result.extraction?.receiptDate ?? "", vendor: result.extraction?.vendor ?? "", grossAmount: result.extraction?.grossAmountCents == null ? "" : (result.extraction.grossAmountCents / 100).toFixed(2).replace(".", ",") });
      setStatus("OCR-Daten prüfen. Firma und Zieltransaktion sind serverseitig an diesen Tab gebunden.");
    } catch (error) { setTargetCanonical(null); setStatus(error instanceof Error ? error.message : "Auslesung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const saveTargetReceipt = async () => {
    if (!target || !targetCanonical || !targetDraft || busy || targetCanonical.qualityStatus !== "passed") return;
    const grossAmountCents = centsFromDraft(targetDraft.grossAmount);
    if (!targetDraft.receiptDate || targetDraft.vendor.trim().length < 2 || grossAmountCents === null) return setStatus("Datum, Firma/Lieferant und Bruttobetrag müssen vollständig geprüft sein.");
    setBusy(true); setStatus("Beleg und firmengebundene Kontoverknüpfung werden validiert …");
    try {
      const canonical = await stageOriginalReceiptSources(targetCanonical, targetFiles);
      const params = new URLSearchParams({ action: "save", company, stream: "account_card", paymentMethod, receiptKind: "business", targetTransactionId: String(target.id), receiptDate: targetDraft.receiptDate, vendor: targetDraft.vendor.trim(), grossAmountCents: String(grossAmountCents) });
      const response = await fetch(`/api/receipts?${params}`, { method: "POST", headers: { "Content-Type": "application/pdf", "X-Receipt-Filename": encodeURIComponent(canonical.file.name), "X-Receipt-Source-Type": canonical.sourceType, "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n").slice(0, 1400)), "X-Receipt-Page-Count": String(canonical.pageCount), "X-Receipt-Quality-Status": canonical.qualityStatus, "X-Receipt-Original-Source-Ids": canonical.originalSourceIds?.join(",") ?? "" }, body: canonical.file });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Beleg und Transaktion konnten nicht verknüpft werden.");
      toast(`${accountCompanyNames[company]}: Beleg geprüft und eindeutig zugeordnet. Keine Buchung ausgelöst.`); clearTarget(); await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Speichern fehlgeschlagen. Die offene Zeile bleibt sichtbar."); }
    finally { setBusy(false); }
  };

  const startDocumentUpload = (kind: AccountDocumentKind) => {
    clearTarget(); clearDocument(); setDocumentKind(kind);
    window.setTimeout(() => documentFileInput.current?.click(), 0);
  };
  const inspectDocument = async (files: File[]) => {
    if (!files.length || !documentKind || busy) return;
    setBusy(true); setStatus(`${accountDocumentNames[documentKind]} wird lokal normalisiert und ausgelesen …`);
    try {
      let canonical = await createCanonicalReceipt(files);
      setDocumentFiles(files); setDocumentCanonical(canonical); setDocumentPreviewUrl(URL.createObjectURL(canonical.file));
      if (canonical.qualityStatus !== "passed") return setStatus(canonical.issues.map((issue) => issue.message).join(" "));
      const params = new URLSearchParams({ action: "extract", company, documentKind });
      const response = await fetch(`/api/accounting/account-card/documents?${params}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/pdf", "X-RG-CSRF": "same-origin", "X-Receipt-Filename": encodeURIComponent(canonical.file.name), "X-Receipt-Source-Type": canonical.sourceType, "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n").slice(0, 1400)), "X-Receipt-Page-Count": String(canonical.pageCount), "X-Receipt-Quality-Status": canonical.qualityStatus }, body: canonical.file });
      const result = await response.json().catch(() => ({})) as { extraction?: { documentDate: string | null; periodStart: string | null; periodEnd: string | null; description: string | null; ocrText: string | null }; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Die Unterlage konnte nicht ausgelesen werden.");
      if (!canonical.ocrTextPresent) canonical = await addOcrTextLayer(canonical, result.extraction?.ocrText ?? "");
      setDocumentCanonical(canonical); setDocumentPreviewUrl((current) => { if (current) URL.revokeObjectURL(current); return URL.createObjectURL(canonical.file); });
      setDocumentDraft({ documentDate: result.extraction?.documentDate ?? "", periodStart: result.extraction?.periodStart ?? "", periodEnd: result.extraction?.periodEnd ?? "", description: result.extraction?.description ?? accountDocumentNames[documentKind] });
      setStatus("Dokumentdatum, Zeitraum und Beschreibung vor Speicherung prüfen.");
    } catch (error) { setDocumentCanonical(null); setStatus(error instanceof Error ? error.message : "Dokumentauslesung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const saveDocument = async () => {
    if (!documentKind || !documentCanonical || !documentDraft || busy || documentCanonical.qualityStatus !== "passed") return;
    const hasPeriod = Boolean(documentDraft.periodStart && documentDraft.periodEnd);
    if (!documentDraft.documentDate && !hasPeriod) return setStatus("Bitte Dokumentdatum oder vollständigen Abrechnungszeitraum bestätigen.");
    if (documentDraft.description.trim().length < 2) return setStatus("Bitte eine kurze Dokumentbeschreibung bestätigen.");
    setBusy(true); setStatus("Arbeitsfassung und revisionssichere Originalquelle werden getrennt gespeichert …");
    try {
      const canonical = await stageOriginalReceiptSources(documentCanonical, documentFiles);
      const params = new URLSearchParams({ action: "save", company, documentKind, documentDate: documentDraft.documentDate, periodStart: documentDraft.periodStart, periodEnd: documentDraft.periodEnd, description: documentDraft.description.trim() });
      const response = await fetch(`/api/accounting/account-card/documents?${params}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/pdf", "X-RG-CSRF": "same-origin", "X-Receipt-Filename": encodeURIComponent(canonical.file.name), "X-Receipt-Source-Type": canonical.sourceType, "X-Receipt-Source-Filenames": encodeURIComponent(canonical.sourceFilenames.join("\n").slice(0, 1400)), "X-Receipt-Page-Count": String(canonical.pageCount), "X-Receipt-Quality-Status": canonical.qualityStatus, "X-Receipt-Original-Source-Ids": canonical.originalSourceIds?.join(",") ?? "" }, body: canonical.file });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Die Unterlage konnte nicht gespeichert werden.");
      toast(`${accountDocumentNames[documentKind]} für ${accountCompanyNames[company]} gespeichert.`); clearDocument(); await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Speicherung fehlgeschlagen."); }
    finally { setBusy(false); }
  };

  const confirmUniqueMatch = async (transaction: AccountCardTransaction) => {
    const receipt = transaction.candidateReceipts[0];
    if (!receipt || busy || !window.confirm(`Eindeutige Zuordnung für ${accountCompanyNames[company]} bestätigen?\n\n${transaction.reference}\n${money(transaction.amountCents, transaction.currency)}\n↔ ${receipt.filename}\n\nDies ist nur ein Kontomatch und keine Buchung.`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/accounting/account-card", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-RG-CSRF": "same-origin" }, body: JSON.stringify({ action: "confirm_match", company, transactionId: transaction.id, receiptId: receipt.id }) });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Die Zuordnung konnte nicht bestätigt werden.");
      toast("Firmengebundene Zuordnung bestätigt; keine Buchung ausgelöst."); await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Zuordnung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const transactionState = (transaction: AccountCardTransaction) => transaction.matchState === "matched" ? "✓ zugeordnet" : transaction.matchState === "unique_candidate" ? "Eindeutiger Vorschlag" : transaction.matchState === "ambiguous" ? "Mehrfachtreffer · Admin-Prüfung" : transaction.matchState === "proposed" ? "Vorschlag prüfen" : "Beleg fehlt";
  const receiptState = (receiptId: number) => data?.transactions.some((transaction) => transaction.matchState === "matched" && transaction.matchedReceipt?.id === receiptId) ? "✓ zugeordnet" : data?.transactions.some((transaction) => transaction.candidateReceipts.some((receipt) => receipt.id === receiptId)) ? "Zuordnung prüfen" : "Noch nicht zugeordnet";
  const openTransactions = data?.transactions.filter((transaction) => transaction.matchState !== "matched") ?? [];
  const formatDate = (value: string | null) => value ? new Intl.DateTimeFormat("de-DE").format(new Date(`${value}T00:00:00`)) : "Datum prüfen";
  const sourceLabel = company === "Restaurant" ? "SumUp-Kontoverlauf" : "City-Kontoverlauf";

  if (!companyChosen) return <section className="stack account-card-workspace"><Card title="Firma auswählen"><div className="account-company-tabs account-company-gate" aria-label="Unternehmen für Konto und Karte"><button onClick={() => chooseCompany("Restaurant")}>Robertino’s</button><button onClick={() => chooseCompany("Apartments")}>City Apartments Trier GmbH</button></div></Card></section>;

  return <section className="stack account-card-workspace">
    <input ref={targetFileInput} className="file-input" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,image/webp,application/pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.pdf" onChange={(event) => void inspectTarget(Array.from(event.target.files ?? []))}/>
    <input ref={documentFileInput} className="file-input" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,image/webp,application/pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.pdf" onChange={(event) => void inspectDocument(Array.from(event.target.files ?? []))}/>
    <Card title="Ausgewählte Firma"><div className="account-company-tabs" role="tablist" aria-label="Unternehmen für Konto und Karte"><button role="tab" aria-selected={company === "Restaurant"} className={company === "Restaurant" ? "active" : "outline"} disabled={busy} onClick={() => chooseCompany("Restaurant")}>Robertino’s</button><button role="tab" aria-selected={company === "Apartments"} className={company === "Apartments" ? "active" : "outline"} disabled={busy} onClick={() => chooseCompany("Apartments")}>City Apartments Trier GmbH</button></div><p className="hint">Alle folgenden Status-, Transaktions-, Beleg- und Dokumentlisten sind serverseitig auf <b>{accountCompanyNames[company]}</b> begrenzt.</p><button className="plain" disabled={busy} onClick={() => { clearTarget(); clearDocument(); setCompanyChosen(false); setData(null); setStatus("Bitte zuerst ein Unternehmen auswählen."); }}>Unternehmen neu auswählen</button></Card>
    <Card title={company === "Restaurant" ? "SumUp verbinden" : "Sparkassenkonto verbinden"}>
      <div className="connector-status"><div><b>{data?.connector.accountLabel ?? data?.connector.label ?? (company === "Restaurant" ? "SumUp" : "Sparkassenkonto")}</b><span>{data?.connector.configured ? "Geheimnis verschlüsselt im Serverbereich" : company === "Restaurant" ? "Noch kein API-Key hinterlegt" : "Noch kein zugelassener Open-Banking-Anbieter ausgewählt"}</span></div><strong className={data?.connector.configured ? "ready" : "waiting"}>{data?.connector.externalSyncEnabled ? "Verbunden" : "Nicht verbunden"}</strong></div>
      <p>{data?.connector.message ?? "Verbindungsstatus wird geladen …"}</p>
      {data?.connector.lastError ? <p className="callout">{data.connector.lastError}</p> : null}
      {data?.connector.lastSyncedAt ? <p className="hint">Letzter nur-lesender Abgleich: {formatChatTimestamp(data.connector.lastSyncedAt)}</p> : null}
      {company === "Restaurant" ? <><p className="hint">Der API-Key wird im Passwortfeld eingegeben, erst serverseitig mit <code>GET /v0.1/me</code> geprüft und anschließend AES-GCM-verschlüsselt gespeichert. Er erscheint nie in URL, Browser-Speicher, Protokoll oder API-Antwort. Die App führt ausschließlich GET-Abfragen aus.</p><div className="integration-actions"><button disabled={busy} onClick={() => setShowSumUpDialog(true)}>{data?.connector.configured ? "SumUp API-Key ersetzen" : "SumUp API-Key hinterlegen"}</button>{data?.connector.configured ? <><button className="outline" disabled={busy} onClick={() => void runSumUpAction("sync_sumup")}>Transaktionen nur lesend abgleichen</button><button className="outline" disabled={busy} onClick={() => void runSumUpAction("disconnect_sumup")}>SumUp trennen</button></> : null}</div></> : <><p className="hint">Hier werden ausdrücklich keine Onlinebanking-Zugangsdaten, PIN/TAN oder erfundene API-Key-Felder angeboten. Ein echter Kontozugriff darf später nur über einen zugelassenen AISP/Open-Banking-Anbieter mit ausdrücklicher Bankzustimmung und SCA erfolgen.</p><button className="outline" disabled>Open-Banking-Anbieter noch auszuwählen</button></>}
    </Card>
    <Card title="Konto- und Kartenunterlagen"><div className="account-document-actions"><button disabled={busy} onClick={() => startDocumentUpload("account_statement")}>Kontoauszug hochladen</button><button disabled={busy} onClick={() => startDocumentUpload("credit_card_statement")}>Kreditkartenabrechnung hochladen</button><button className="outline" disabled={busy} onClick={() => startDocumentUpload("online_transfer_document")}>Weiteres Dokument · Online/Überweisung</button></div><p className="hint">Firma und Dokumentart stammen fest aus diesem Tab und der gewählten Aktion. Diese Unterlagen sind Nachweise und werden nicht als Ausgaben gezählt.</p>{data?.documents.length ? <div className="account-match-list">{data.documents.map((document) => <article className="account-match-row" key={document.id}><div><b>{accountDocumentNames[document.documentKind]} · {document.description}</b><small>{document.documentDate ? formatDate(document.documentDate) : document.periodStart && document.periodEnd ? `${formatDate(document.periodStart)} – ${formatDate(document.periodEnd)}` : "Zeitraum prüfen"}</small><small>{document.filename} · {document.canonicalPageCount} Seite(n) · Hochgeladen von: {document.uploaderDisplayNameSnapshot}</small></div><span className="match-state">Geschützte SW-PDF-Arbeitsfassung</span><button className="outline" onClick={() => setPreviewDocument({ id: document.id, company, filename: document.filename })}>PDF öffnen</button></article>)}</div> : <p className="hint">Für dieses Unternehmen sind noch keine Konto- oder Kartenunterlagen gespeichert.</p>}</Card>
    {documentKind ? <Card title={`${accountDocumentNames[documentKind]} · ${accountCompanyNames[company]}`}><p className="hint">Noch nicht gespeichert. Bilder und PDFs durchlaufen dieselbe lokale Schwarz-Weiß-PDF- und Qualitätsstrecke.</p>{documentPreviewUrl ? <div className="local-receipt-preview"><object data={documentPreviewUrl} type="application/pdf" aria-label="Lokale Dokumentvorschau"/></div> : null}{documentDraft ? <div className="review-grid"><label>Dokumentdatum<input type="date" value={documentDraft.documentDate} disabled={busy} onChange={(event) => setDocumentDraft({ ...documentDraft, documentDate: event.target.value })}/></label><label>Zeitraum von<input type="date" value={documentDraft.periodStart} disabled={busy} onChange={(event) => setDocumentDraft({ ...documentDraft, periodStart: event.target.value })}/></label><label>Zeitraum bis<input type="date" value={documentDraft.periodEnd} disabled={busy} onChange={(event) => setDocumentDraft({ ...documentDraft, periodEnd: event.target.value })}/></label><label>Beschreibung<input value={documentDraft.description} disabled={busy} onChange={(event) => setDocumentDraft({ ...documentDraft, description: event.target.value })}/></label></div> : null}<div className="upload-actions">{documentDraft ? <button disabled={busy || documentCanonical?.qualityStatus !== "passed"} onClick={() => void saveDocument()}>Geprüft speichern</button> : <button disabled={busy} onClick={() => documentFileInput.current?.click()}>Datei auswählen</button>}<button className="outline" disabled={busy} onClick={clearDocument}>Abbrechen</button></div></Card> : null}
    <Card title={`${sourceLabel} und Transaktionen`}>
      {status ? <p className="hint">{status}</p> : null}
      {data?.sources.length ? <div className="account-match-list">{data.sources.map((source) => <div className="source-row" key={source.id}><b>{source.filename}</b><span>{source.recordCount ?? 0} Bewegungen · {source.month} · {source.status}</span></div>)}</div> : <p className="callout"><b>Noch keine echte Kontoverlaufsquelle für {accountCompanyNames[company]} vorhanden.</b><br/>Es werden keine Transaktionen oder Platzhalterbeträge erfunden.</p>}
      {data?.transactions.length ? <div className="account-match-list">{data.transactions.map((transaction) => <article className="account-match-row" key={transaction.id}><div><b>{formatDate(transaction.bookingDate)} · {transaction.reference}</b><small>{sourceLabel} · {transaction.direction}</small></div><strong>{money(transaction.amountCents, transaction.currency, true)}</strong><span className={`match-state ${transaction.matchState}`}>{transactionState(transaction)}</span>{transaction.matchState === "unique_candidate" ? <button disabled={busy} onClick={() => void confirmUniqueMatch(transaction)}>Zuordnung bestätigen</button> : null}</article>)}</div> : <p className="hint">Keine echten, diesem Unternehmen zugeordneten Kontotransaktionen vorhanden.</p>}
    </Card>
    <Card title="Kredit- und Debitkartenbelege">{data?.cardReceipts.length ? <div className="account-match-list">{data.cardReceipts.map((receipt) => <article className="account-match-row" key={receipt.id}><div><b>{formatDate(receipt.receiptDate)} · {receipt.vendor ?? receipt.filename}</b><small>{receipt.filename} · {paymentMethodLabel(receipt.paymentMethod)}</small><small>Hochgeladen von: {receipt.uploadedBy}</small></div><strong>{money(receipt.grossAmountCents, receipt.currency)}</strong><span className="match-state">{receiptState(receipt.id)}</span><button className="outline" onClick={() => setPreviewReceipt({ id: receipt.id, filename: receipt.filename })}>Original / PDF</button></article>)}</div> : <p className="hint">Noch keine Kredit- oder Debitkartenbelege für dieses Unternehmen.</p>}</Card>
    <Card title="Online- und Überweisungsbelege">{data?.transferReceipts.length ? <div className="account-match-list">{data.transferReceipts.map((receipt) => <article className="account-match-row" key={receipt.id}><div><b>{formatDate(receipt.receiptDate)} · {receipt.vendor ?? receipt.filename}</b><small>{receipt.filename} · {paymentMethodLabel(receipt.paymentMethod)}</small><small>Hochgeladen von: {receipt.uploadedBy}</small></div><strong>{money(receipt.grossAmountCents, receipt.currency)}</strong><span className="match-state">{receiptState(receipt.id)}</span><button className="outline" onClick={() => setPreviewReceipt({ id: receipt.id, filename: receipt.filename })}>Original / PDF</button></article>)}</div> : <p className="hint">Noch keine Online- oder Überweisungsbelege für dieses Unternehmen.</p>}</Card>
    <Card title="Bitte fehlende Belege hochladen">{data?.sources.length === 0 ? <p className="hint">Diese Liste bleibt leer, bis eine echte firmenspezifische Kontoverlaufsquelle vorhanden ist.</p> : openTransactions.length ? <div className="account-match-list">{openTransactions.map((transaction) => <article className="account-match-row missing-receipt" key={transaction.id}><div><b>{formatDate(transaction.bookingDate)} · {transaction.reference}</b><small>Quelle: {sourceLabel} · {transactionState(transaction)}</small></div><strong>{money(transaction.amountCents, transaction.currency, true)}</strong>{transaction.matchState === "unique_candidate" ? <button disabled={busy} onClick={() => void confirmUniqueMatch(transaction)}>Eindeutigen Beleg zuordnen</button> : transaction.matchState === "ambiguous" ? <button className="outline" disabled>Admin-Prüfung erforderlich</button> : <button disabled={busy} onClick={() => startTargetUpload(transaction)}>Beleg hochladen</button>}</article>)}</div> : <p className="callout">✓ Alle kontorelevanten Zahlungen dieses Unternehmens sind eindeutig zugeordnet.</p>}</Card>
    {target ? <Card title={`Beleg gezielt binden · ${accountCompanyNames[company]}`}><div className="source-row"><b>{target.reference}</b><span>{formatDate(target.bookingDate)} · {money(target.amountCents, target.currency, true)}</span></div>{targetPreviewUrl ? <div className="local-receipt-preview"><object data={targetPreviewUrl} type="application/pdf" aria-label="Lokale Belegvorschau"/></div> : null}<div className="review-grid"><label>Firma<input value={accountCompanyNames[company]} disabled readOnly/></label><label>Zahlungsart<select value={paymentMethod} disabled={busy} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label>{targetDraft ? <><label>Datum auf Beleg<input type="date" value={targetDraft.receiptDate} disabled={busy} onChange={(event) => setTargetDraft({ ...targetDraft, receiptDate: event.target.value })}/></label><label>Firma / Lieferant<input value={targetDraft.vendor} disabled={busy} onChange={(event) => setTargetDraft({ ...targetDraft, vendor: event.target.value })}/></label><label>Bruttobetrag in EUR<input inputMode="decimal" value={targetDraft.grossAmount} disabled={busy} onChange={(event) => setTargetDraft({ ...targetDraft, grossAmount: event.target.value })}/></label></> : null}</div><div className="upload-actions">{targetDraft ? <button disabled={busy || targetCanonical?.qualityStatus !== "passed"} onClick={() => void saveTargetReceipt()}>Geprüft speichern & eindeutig zuordnen</button> : <button disabled={busy} onClick={() => targetFileInput.current?.click()}>Datei auswählen</button>}<button className="outline" disabled={busy} onClick={clearTarget}>Abbrechen</button></div></Card> : null}
    {showSumUpDialog ? <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target && !busy) { setShowSumUpDialog(false); setSumUpApiKey(""); } }}><section className="modal" role="dialog" aria-modal="true" aria-label="SumUp API-Key hinterlegen"><button className="close" disabled={busy} aria-label="Dialog schließen" onClick={() => { setShowSumUpDialog(false); setSumUpApiKey(""); }}>×</button><small>Robertino’s · Administrator</small><h2>{data?.connector.configured ? "SumUp API-Key ersetzen" : "SumUp API-Key hinterlegen"}</h2><p>Füge den geheimen SumUp API-Key ausschließlich hier ein. Der Browser behält ihn nur für diesen Dialog; nach dem Klick wird das Feld sofort geleert.</p><label className="secure-field"><span>Geheimer SumUp API-Key</span><input type="password" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" spellCheck={false} value={sumUpApiKey} disabled={busy} onChange={(event) => setSumUpApiKey(event.target.value)} placeholder="API-Key ausschließlich hier einfügen"/><small>Kein öffentlicher Schlüssel. Nicht in Chat, Notizen oder URL einfügen.</small></label><div className="connection-scope"><b>Technisch erzwungener Umfang</b><span>✓ Händlerprofil einmal lesend prüfen</span><span>✓ Transaktionshistorie nur nach separatem Admin-Klick lesen</span><span>✓ keine Zahlung, Erstattung oder Änderung auslösen</span></div><button disabled={busy || sumUpApiKey.trim().length < 20} onClick={() => void runSumUpAction("connect_sumup")}>{busy ? "Key wird sicher geprüft …" : "Serverseitig prüfen und verschlüsselt speichern"}</button></section></div> : null}
    <ReceiptPreviewModal target={previewReceipt} onClose={() => setPreviewReceipt(null)}/><AccountDocumentPreviewModal target={previewDocument} onClose={() => setPreviewDocument(null)}/>
  </section>;
}

function LegacyReceiptUpload({ company, toast, stream = "general" }: { company: Company; toast: (text: string) => void; stream?: ReceiptStream }) {
  const [receiptCompany, setReceiptCompany] = useState<Company>(company === "Buchhaltung" ? "Buchhaltung" : company);
  const [records, setRecords] = useState<ReceiptRow[]>([]);
  const [canViewRecords, setCanViewRecords] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Lade Buchhaltungs-Eingang …");
  const [cashExpense, setCashExpense] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<ReceiptPaymentMethod>(stream === "account_card" ? "bank_account" : "unassigned");
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const activeStream: ReceiptStream = stream === "general" && cashExpense ? "cash_expense" : stream;
  const isAccountCard = activeStream === "account_card";
  const isCashExpense = activeStream === "cash_expense";
  const flowTitle = isAccountCard ? "Konto- & Kartenbeleg hochladen" : isCashExpense ? "Barausgabe aus der Kasse" : "Beleg hochladen";
  const listTitle = isAccountCard ? "Konto- & Karten-Eingang · Abgleich offen" : isCashExpense ? "Barausgaben-Warteschlange · Trockenlauf" : "Buchhaltungs-Eingang · chronologisch · neueste zuerst";
  const infoText = isAccountCard
    ? "Dieser Eingang ist nur für im Adminbereich hochgeladene Konto-, EC- und Kartenbelege. Er bleibt getrennt vom normalen Beleg-Ordner und wird später gegen Konto- und Kartenabrechnungen abgeglichen."
    : isCashExpense
      ? "Der Originalbeleg wird als Barausgabe aus der Kasse abgelegt. Nach vollständiger Auslesung erscheint er nur in der geschützten Kassen-Warteschlange für einen Trockenlauf."
      : "Foto, Bild oder PDF auswählen. Der Originalbeleg wird sofort im passenden Buchhaltungsordner abgelegt und danach ausgelesen.";
  const load = async () => {
    const response = await fetch(`/api/receipts?stream=${encodeURIComponent(activeStream)}`);
    const data = await response.json().catch(() => ({})) as { records?: ReceiptRow[]; canView?: boolean; error?: string };
    if (response.ok) { setRecords(data.records ?? []); setCanViewRecords(data.canView ?? true); setStatus(""); }
    else setStatus(data.error ?? "Buchhaltungs-Eingang ist nicht erreichbar.");
  };
  useEffect(() => {
    setCashExpense(false);
    setPaymentMethod(stream === "account_card" ? "bank_account" : "unassigned");
  }, [stream]);
  useEffect(() => { void load(); }, [activeStream]);
  const upload = async (file?: File) => {
    if (!file || busy) return;
    setBusy(true);
    setStatus(`„${file.name}“ wird sicher in Buchhaltung abgelegt und ausgelesen …`);
    try {
      const selectedPaymentMethod: ReceiptPaymentMethod = isCashExpense ? "cash" : isAccountCard ? paymentMethod : "unassigned";
      const params = new URLSearchParams({ company: receiptCompany, stream: activeStream, paymentMethod: selectedPaymentMethod });
      const response = await fetch(`/api/receipts?${params.toString()}`, {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Receipt-Filename": encodeURIComponent(file.name),
        },
        body: file,
      });
      const data = await response.json().catch(() => ({})) as { error?: string; notice?: string };
      if (!response.ok) throw new Error(data.error ?? `Upload fehlgeschlagen (Servercode ${response.status}).`);
      toast(data.notice ?? (isAccountCard ? "Konto- oder Kartenbeleg getrennt gespeichert." : isCashExpense ? "Barausgabe sicher in die Kassen-Warteschlange übernommen." : `Beleg erfolgreich im Buchhaltungsordner ${titles[receiptCompany]} gespeichert.`));
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Upload fehlgeschlagen."); }
    finally { setBusy(false); if (cameraInput.current) cameraInput.current.value = ""; if (fileInput.current) fileInput.current.value = ""; }
  };
  const retryExtraction = async (id: number) => {
    if (busy) return;
    setBusy(true);
    setStatus("Beleg wird erneut und strukturiert ausgelesen …");
    try {
      const response = await fetch("/api/receipts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      const data = await response.json().catch(() => ({})) as { record?: ReceiptRow; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Die erneute Auslesung ist fehlgeschlagen.");
      toast(data.record?.extractionStatus === "complete" ? "Beleg vollständig ausgelesen." : "Ein Wert ist noch unklar. Bitte Beleg prüfen.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Die erneute Auslesung ist fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const money = (cents: number | null, currency: string) => cents === null ? "Prüfen" : new Intl.NumberFormat("de-DE", { style: "currency", currency }).format(cents / 100);
  const recordStatus = (record: ReceiptRow) => {
    if (editablePaymentMethod(record.paymentMethod) === "unassigned") return "Unbezahlt / offen";
    if (record.extractionStatus !== "complete") return <><b>Prüfen</b><button className="plain receipt-retry" disabled={busy} onClick={() => void retryExtraction(record.id)}>Erneut auslesen</button></>;
    if (record.documentStream === "account_card") return reconciliationStatusLabel(record.reconciliationStatus);
    if (record.documentStream === "cash_expense") return cashbookStatusLabel(record.cashbookStatus);
    return "Ausgelesen";
  };
  return <section className="stack"><section className="grid two"><Card title={flowTitle}><p>{infoText}</p><label>Ordner / Firma<select value={receiptCompany} onChange={(event) => setReceiptCompany(event.target.value as Company)} disabled={busy}>{(Object.keys(titles) as Company[]).map((item) => <option value={item} key={item}>{titles[item]}</option>)}</select></label>{stream === "general" && <label className="hint"><input type="checkbox" checked={cashExpense} disabled={busy} onChange={(event) => setCashExpense(event.target.checked)} /> Als Barausgabe aus der Kasse vormerken</label>}{isAccountCard && <label>Zahlungsweg<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as ReceiptPaymentMethod)} disabled={busy}><option value="bank_account">Konto / Überweisung</option><option value="ec_card">EC / Girokarte</option><option value="visa">Visa</option><option value="credit_card">Andere Kreditkarte</option><option value="other_card">Andere Karte</option></select></label>}<input ref={cameraInput} className="file-input" type="file" accept="image/*" capture="environment" onChange={(event) => void upload(event.target.files?.[0])} /><input ref={fileInput} className="file-input" type="file" accept="image/*,application/pdf,.pdf" onChange={(event) => void upload(event.target.files?.[0])} /><div className="upload-actions"><button disabled={busy} onClick={() => cameraInput.current?.click()}>📷 Foto aufnehmen</button><button className="outline" disabled={busy} onClick={() => fileInput.current?.click()}>📎 Bild oder PDF auswählen</button></div><p className="hint">{busy ? status : status || (isAccountCard ? "Noch keine Konto- oder Kartenbelege in diesem getrennten Eingang." : "Nach dem Upload sehen Mitarbeitende nur die Bestätigung. Der Buchhaltungs-Eingang bleibt geschützt.")}</p></Card><Card title={isAccountCard ? "Abgleich vorbereiten" : isCashExpense ? "Kassen-Trockenlauf" : "Automatische Auslesung"}>{isAccountCard ? <><Task text="Datum, Firma und Bruttobetrag auslesen" assignee="bei Unklarheit: Prüfen"/><Task text="Zahlungsweg getrennt erfassen" assignee="Konto, EC, Visa oder Karte"/><Task text="Gegen Konto- und Kartenabrechnung abgleichen" assignee="erst nach angebundener Abrechnung"/><p className="hint">Kein Beleg wird in die Kasse geschrieben. Der Abgleich bleibt bis zur Freigabe nur vorbereitend.</p></> : isCashExpense ? <><Task text="Datum, Zweck und Betrag auslesen" assignee="bei Unklarheit: Prüfen"/><Task text="Nur vollständig ausgelesene Barausgaben vormerken" assignee="bereit für Trockenlauf"/><Task text="Spätere Übergabe an enforePOS protokollieren" assignee="noch keine echte Buchung"/><p className="hint">Die finale Kassenbuchung bleibt gesperrt, bis ein kontrollierter Test erfolgreich war.</p></> : <><Task text="Datum auf Beleg, Rechnung oder Dokument erkennen" assignee="bei Unklarheit: Prüfen"/><Task text="Geschäft / Firma erkennen" assignee="bei Unklarheit: Prüfen"/><Task text="Bruttobetrag und Währung erkennen" assignee="bei Unklarheit: Prüfen"/><p className="hint">Originaldatei und Auslesewerte bleiben zusammen im Buchhaltungs-Eingang.</p></>}</Card></section>{canViewRecords !== false && <Card title={listTitle}>{status && !busy ? <p className="hint">{status}</p> : records.length ? <div className="receipt-table"><div className="receipt-row receipt-head"><span>Belegdatum</span><span>Firma / Geschäft</span><span>Brutto</span><span>{isAccountCard ? "Zahlungsweg" : "Ordner"}</span><span>{isAccountCard ? "Abgleich" : isCashExpense ? "Kassenstatus" : "Status"}</span></div>{records.map((record) => <div className="receipt-row" key={record.id}><span>{record.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${record.receiptDate}T00:00:00`)) : "Prüfen"}<small>{record.filename}</small></span><span>{record.vendor ?? "Prüfen"}<small>Upload: {record.uploadedBy} · {formatChatTimestamp(record.createdAt)}</small></span><span>{money(record.grossAmountCents, record.currency)}</span><span>{isAccountCard ? paymentMethodLabel(record.paymentMethod) : accountingCompanyLabel(record.company)}</span><span>{recordStatus(record)}</span></div>)}</div> : <p className="hint">{isAccountCard ? "Noch keine Konto- oder Kartenbelege im getrennten Eingang." : isCashExpense ? "Noch keine Barausgaben in der Warteschlange." : "Noch keine Belege im Eingang."}</p>}</Card>}</section>;
}

type CashbookQueueRow = { id: number; receiptUploadId: number; company: Company; receiptDate: string | null; vendor: string | null; purpose: string | null; amountCents: number | null; currency: string; status: string; handoffStatus: string | null; externalReference: string | null; lastError: string | null; claimedAt: string | null; dryRunAt: string | null; postedAt: string | null; createdAt: string; updatedAt: string; filename: string; paymentMethod: string; extractionStatus: string; uploadedBy?: string; selectable: boolean };
type PosDailyClosureRow = { id: number; company: Company; businessDate: string; cashCents: number | null; ecCardCents: number | null; voucherCents: number | null; otherCardCents: number | null; totalCents: number | null; currency: string; sourceType: string; status: string; importedAt: string | null };
type CashPosition = { openingBalanceCents: number | null; confirmedCashIncomeCents: number; bookedCashExpenseCents: number; currentCashBalanceCents: number | null; complete: boolean; closureCount: number; bookedExpenseCount: number; openingBalanceDate: string | null; dataUpdatedAt: string | null; sourceStatus: { openingBalance: string; dailyClosures: string; bookedExpenses: string } };
type CashbookData = { cashExpenses: CashbookQueueRow[]; cashExpenseSummary: { totalAmountCents: number; includedCount: number; amountNeedsReviewCount: number; currency: string }; bookedExpenses: CashbookQueueRow[]; archiveMonth: string; dailyClosures: PosDailyClosureRow[]; activeBatches: Array<{ id: string; status: string; itemCount: number; totalAmountCents: number; expiresAt: string; createdAt: string }>; cashPosition: CashPosition };
type CashbookDeviceData = { pairings: Array<{ id: string; status: string; createdAt: string; expiresAt: string; claimedAt: string | null }>; devices: Array<{ id: string; name: string; status: string; pairedAt: string; lastSeenAt: string | null; revokedAt: string | null }> };
type CashbookHandoffFeedback = { kind: "waiting" | "success" | "error"; message: string; batchId?: string; expiresAt?: string };
type PendingCashbookHandoff = { traceId: string; receiptUploadIds: number[]; itemCount: number; totalAmountCents: number };

const CASHBOOK_HANDOFF_CLIENT_VERSION = "rg-handoff-2026-08-01-r4";

function createCashbookClientRequestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `rg-${Date.now().toString(36)}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function traceCashbookHandoff(traceId: string, stage: "click_intent" | "blocked_busy" | "blocked_selection" | "dialog_cancelled" | "fetch_start" | "fetch_failed") {
  await fetch("/api/cashbook/handoff", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "trace_intent", traceId, stage, clientVersion: CASHBOOK_HANDOFF_CLIENT_VERSION }),
  }).catch(() => undefined);
}

function CashbookPreparation({ toast }: { toast: (text: string) => void }) {
  const [data, setData] = useState<CashbookData | null>(null);
  const [status, setStatus] = useState("Lade Kassenbuch …");
  const [busy, setBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [archiveMonth, setArchiveMonth] = useState("2026-07");
  const [editing, setEditing] = useState<CashbookQueueRow | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPreviewTarget | null>(null);
  const [editDraft, setEditDraft] = useState({ receiptDate: "", vendor: "", amount: "", paymentMethod: "cash" as NewReceiptPaymentMethod });
  const [deviceData, setDeviceData] = useState<CashbookDeviceData>({ pairings: [], devices: [] });
  const [pairingCode, setPairingCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [handoffFeedback, setHandoffFeedback] = useState<CashbookHandoffFeedback | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<PendingCashbookHandoff | null>(null);
  const load = async (withToast = false) => {
    const [response, deviceResponse] = await Promise.all([fetch(`/api/cashbook?month=${encodeURIComponent(archiveMonth)}`), fetch("/api/cashbook/device/pairings")]);
    const [next, nextDevices] = await Promise.all([response.json().catch(() => ({})), deviceResponse.json().catch(() => ({}))]) as [CashbookData & { error?: string }, CashbookDeviceData & { error?: string }];
    if (!response.ok) return setStatus(next.error ?? "Kassenbuch ist nicht erreichbar.");
    setData(next);
    if (deviceResponse.ok) setDeviceData(nextDevices);
    setSelectedIds((current) => new Set([...current].filter((id) => next.cashExpenses.some((row) => row.receiptUploadId === id && row.selectable))));
    setStatus("");
    if (withToast) toast("Kassenbuch-Warteschlange aktualisiert.");
  };
  useEffect(() => { void load(); }, [archiveMonth]);
  const money = (cents: number | null, currency: string) => cents === null ? "—" : new Intl.NumberFormat("de-DE", { style: "currency", currency }).format(cents / 100);
  const cashExpenses = data?.cashExpenses ?? [];
  const selectionRows = selectedIds.size ? cashExpenses.filter((row) => selectedIds.has(row.receiptUploadId) && row.selectable) : cashExpenses.filter((row) => row.selectable);
  const selectionTotal = selectedIds.size ? selectionRows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0) : data?.cashExpenseSummary.totalAmountCents ?? 0;
  const uncheckedCount = data?.cashExpenseSummary.amountNeedsReviewCount ?? cashExpenses.filter((row) => !row.selectable).length;
  const toggle = (id: number) => setSelectedIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const openEditor = (row: CashbookQueueRow) => {
    setEditing(row);
    setEditDraft({ receiptDate: row.receiptDate ?? "", vendor: row.vendor ?? row.purpose ?? "", amount: row.amountCents === null ? "" : (row.amountCents / 100).toFixed(2).replace(".", ","), paymentMethod: "cash" });
  };
  const draftCents = () => { const value = Number(editDraft.amount.trim().replace(/\s/g, "").replace(/\./g, "").replace(",", ".")); return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null; };
  const saveEdit = async () => {
    if (!editing || busy) return;
    const amountCents = draftCents();
    if (!editDraft.receiptDate || editDraft.vendor.trim().length < 2 || amountCents === null) return setStatus("Datum, Beschreibung und positiver Betrag müssen vollständig geprüft sein.");
    setBusy(true);
    try {
      const response = await fetch("/api/cashbook", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "update_receipt", receiptUploadId: editing.receiptUploadId, receiptDate: editDraft.receiptDate, vendor: editDraft.vendor.trim(), amountCents, paymentMethod: editDraft.paymentMethod }) });
      const result = await response.json().catch(() => ({})) as { movedTo?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Der Beleg konnte nicht aktualisiert werden.");
      toast(result.movedTo === "account_card" ? "Beleg aus der Barkasse entfernt und nach Konto & Karte verschoben." : "Barbeleg erneut geprüft und aktualisiert.");
      setEditing(null);
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Bearbeitung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const deleteCashReceipt = async (row: CashbookQueueRow) => {
    if (busy || !window.confirm(`Ungebuchten Barbeleg wirklich löschen?\n\n${row.filename}\nBetrag: ${money(row.amountCents, row.currency)}\n\nGebuchte oder gesperrte Belege werden serverseitig blockiert.`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/receipts", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.receiptUploadId, filename: row.filename, grossAmountCents: row.amountCents }) });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Der Barbeleg konnte nicht gelöscht werden.");
      toast("Ungebuchter Barbeleg kontrolliert gelöscht.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Löschen fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const createDevicePairing = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/cashbook/device/pairings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create_pairing" }) });
      const result = await response.json().catch(() => ({})) as { pairingCode?: string; expiresAt?: string; error?: string };
      if (!response.ok || !result.pairingCode || !result.expiresAt) throw new Error(result.error ?? "Pairing-Code konnte nicht erstellt werden.");
      setPairingCode({ code: result.pairingCode, expiresAt: result.expiresAt });
      toast("Einmaliger Gerätecode erstellt. Er läuft nach zehn Minuten ab.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Geräte-Kopplung fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const revokeDevice = async (deviceId: string) => {
    if (busy || !window.confirm("Dieses Buchungsgerät wirklich sperren? Laufende, bereits geclaimte Aufgaben bleiben zur manuellen Prüfung gesperrt.")) return;
    setBusy(true);
    try {
      const response = await fetch("/api/cashbook/device/pairings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "revoke_device", deviceId }) });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Gerät konnte nicht gesperrt werden.");
      toast("Buchungsgerät gesperrt.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Gerät konnte nicht gesperrt werden."); }
    finally { setBusy(false); }
  };
  const startHandoff = () => {
    const traceId = createCashbookClientRequestId();
    if (busy) {
      setHandoffFeedback({ kind: "error", message: "Die App verarbeitet noch eine andere Aktion. Bitte warten; es wurde kein Auftrag erstellt." });
      void traceCashbookHandoff(traceId, "blocked_busy");
      return;
    }
    const rows = cashExpenses.filter((row) => selectedIds.has(row.receiptUploadId) && row.selectable);
    if (!rows.length) {
      setHandoffFeedback({ kind: "error", message: "Die sichtbare Auswahl ist nicht mehr bereit. Bitte die Liste aktualisieren und den Beleg erneut auswählen; es wurde kein Auftrag erstellt." });
      void traceCashbookHandoff(traceId, "blocked_selection");
      return;
    }
    const total = rows.reduce((sum, row) => sum + (row.amountCents ?? 0), 0);
    setPendingHandoff({ traceId, receiptUploadIds: rows.map((row) => row.receiptUploadId), itemCount: rows.length, totalAmountCents: total });
    setHandoffFeedback({ kind: "waiting", message: "Klick und Auswahl erkannt. Bitte die sichtbare Sicherheitsabfrage bestätigen." });
    void traceCashbookHandoff(traceId, "click_intent");
  };
  const cancelPendingHandoff = () => {
    if (!pendingHandoff) return;
    void traceCashbookHandoff(pendingHandoff.traceId, "dialog_cancelled");
    setPendingHandoff(null);
    setHandoffFeedback({ kind: "error", message: "Bereitstellung abgebrochen. Die Auswahl bleibt erhalten; es wurde kein Auftrag erstellt." });
  };
  const confirmHandoff = async () => {
    if (!pendingHandoff || busy) return;
    const request = pendingHandoff;
    setBusy(true);
    setHandoffFeedback({ kind: "waiting", message: "Bestätigung erkannt. Der sichere Auftrag wird jetzt in der RG-App erstellt …" });
    try {
      await traceCashbookHandoff(request.traceId, "fetch_start");
      const response = await fetch("/api/cashbook/handoff", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prepare_handoff", clientRequestId: request.traceId, traceId: request.traceId, clientVersion: CASHBOOK_HANDOFF_CLIENT_VERSION, receiptUploadIds: request.receiptUploadIds }),
      });
      const result = await response.json().catch(() => ({})) as { batchId?: string; status?: string; expiresAt?: string; availableDeviceCount?: number; clientVersion?: string; error?: string };
      if (!response.ok || !result.batchId || result.status !== "ready") throw new Error(result.error ?? "Der HTTPS-Auftrag konnte nicht bereitgestellt werden.");
      setHandoffFeedback({ kind: "success", batchId: result.batchId, expiresAt: result.expiresAt, message: `${request.itemCount} Beleg(e) sind für ${result.availableDeviceCount ?? 1} gekoppelten Assistenten bereit. Noch nicht gebucht.` });
      toast("Auftrag kurzlebig bereitgestellt. Die Belege bleiben bis zum Geräte-Claim auf „Bereit“.");
      setPendingHandoff(null);
      setSelectedIds(new Set());
      await load();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Übergabe konnte nicht gestartet werden.";
      void traceCashbookHandoff(request.traceId, "fetch_failed");
      setHandoffFeedback({ kind: "error", message: `${message} Die Auswahl bleibt erhalten; bitte erneut versuchen.` });
      setStatus(message);
    }
    finally { setBusy(false); }
  };
  const cancelBatch = async (batchId: string) => {
    if (busy || !window.confirm("Auftrag kontrolliert abbrechen? Vor dem Claim bleiben Belege bereit; nach einem Claim gehen unbestätigte Belege sicher zur Fehlerprüfung. Bestätigte Buchungen bleiben unveränderlich.")) return;
    setBusy(true);
    try {
      const response = await fetch("/api/cashbook/handoff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel_batch", batchId }) });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Übergabe konnte nicht abgebrochen werden.");
      toast("Auftrag kontrolliert beendet; kein Beleg wurde dadurch gebucht.");
      await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "Abbruch fehlgeschlagen."); }
    finally { setBusy(false); }
  };
  const position = data?.cashPosition;
  return <section className="stack cashbook-workspace">
    <small className="handoff-client-version">Auftragsclient {CASHBOOK_HANDOFF_CLIENT_VERSION}</small>
    {pendingHandoff ? <section className="cashbook-handoff-confirmation" role="dialog" aria-modal="true" aria-label="enforePOS-Auftrag bestätigen"><b>Auftrag wirklich für den Assistenten bereitstellen?</b><span>{pendingHandoff.itemCount} Beleg(e) · {money(pendingHandoff.totalAmountCents, "EUR")}</span><p>Die Belege bleiben „Bereit“, bis der gekoppelte Assistent sie abruft und atomar claimt. Dieser Schritt bucht noch nichts.</p><div><button disabled={busy} onClick={() => void confirmHandoff()}>{busy ? "Wird bereitgestellt …" : "Jetzt sicher bereitstellen"}</button><button className="outline" disabled={busy} onClick={cancelPendingHandoff}>Abbrechen</button></div></section> : null}
    {handoffFeedback ? <div className={`cashbook-handoff-feedback ${handoffFeedback.kind}`} role="status" aria-live="polite"><b>{handoffFeedback.kind === "success" ? "Für Assistent bereit" : handoffFeedback.kind === "error" ? "Bereitstellung fehlgeschlagen" : "Bereitstellung läuft"}</b><span>{handoffFeedback.message}</span>{handoffFeedback.batchId ? <small>Auftrag {handoffFeedback.batchId.slice(0, 8)}{handoffFeedback.expiresAt ? ` · abrufbar bis ${formatChatTimestamp(handoffFeedback.expiresAt)}` : ""}</small> : null}</div> : null}
    <Card title="Rechnerischer Kassenstand · bestätigte Quellen">
      <div className="cash-position-grid"><article><small>Bestätigter Anfangsstand</small><b>{money(position?.openingBalanceCents ?? null, "EUR")}</b><span>{position?.sourceStatus.openingBalance === "confirmed" ? `Stand ${position.openingBalanceDate}` : "Quelle fehlt"}</span></article><article><small>Bestätigte Bar-Einnahmen</small><b>{money(position?.confirmedCashIncomeCents ?? 0, "EUR")}</b><span>{position?.closureCount ?? 0} abgeschlossene, idempotente Geschäftstage</span></article><article><small>Tatsächlich gebuchte Barausgaben</small><b>− {money(position?.bookedCashExpenseCents ?? 0, "EUR")}</b><span>{position?.bookedExpenseCount ?? 0} bestätigte N4-Ergebnisse</span></article><article className="cash-position-result"><small>Aktueller rechnerischer Kassenstand</small><b>{position?.complete ? money(position.currentCashBalanceCents, "EUR") : "Noch nicht vollständig angebunden"}</b><span>{position?.dataUpdatedAt ? `Datenstand ${formatChatTimestamp(position.dataUpdatedAt)}` : "Noch kein vollständiger Datenstand"}</span></article></div><p className="hint">Nur `booked` wird abgezogen. Bereit, in Bearbeitung, Fehlerprüfung, Abbruch und ungeprüfte Beträge verändern den Kassenstand nicht.</p>
    </Card>
    <section className="grid two"><Card title="Barausgaben · aktive Arbeitsliste"><p>Alle neuen Barbelege landen hier. Die Reihenfolge folgt dem Belegdatum: neueste zuerst; fehlende Daten stehen am Ende.</p><Task text="Explizite Auswahl und Sicherheitsabfrage" assignee="nur Administrator"/><Task text="Kurzlebiger HTTPS-Auftrag" assignee="kein Browserzugriff auf den lokalen Rechner"/><Task text="Gebucht erst nach eindeutigem N4-Ergebnis" assignee="pro Beleg idempotent"/><button className="outline" disabled={busy} onClick={() => void load(true)}>Aktualisieren</button></Card><Card title="Sicherer Statusfluss"><Task text="Bereit → in Bearbeitung" assignee="erst nach atomarem Geräte-Claim"/><Task text="Geräte-Lease und Versionsprüfung" assignee="keine Doppelverarbeitung"/><Task text="Fehler oder Timeout" assignee="fail-closed zur Admin-Prüfung"/>{data?.activeBatches.map((batch) => <div className="active-batch" key={batch.id}><span>Auftrag {batch.id.slice(0, 8)} · {batch.itemCount} Belege · {batch.status === "prepared" ? "bereit zum sicheren Abruf" : "in Bearbeitung"}</span><button className="outline" disabled={busy} onClick={() => void cancelBatch(batch.id)}>Auftrag abbrechen</button></div>)}</Card></section>
    <Card title="enforePOS-Assistent als Buchungsgerät koppeln"><p>Der Assistent verbindet sich selbst über HTTPS mit der RG-App. Im Web werden weder lokale Ports noch Geräte-Token oder Cloud-Zugangsdaten eingegeben.</p><div className="upload-actions"><button disabled={busy} onClick={() => void createDevicePairing()}>Einmaligen Gerätecode erstellen</button></div>{pairingCode ? <div className="import-ready"><b>Gerätecode: {pairingCode.code}</b><span>Im lokalen Assistenten eingeben · gültig bis {formatChatTimestamp(pairingCode.expiresAt)}</span></div> : null}{deviceData.devices.length ? <div className="receipt-table"><div className="receipt-row receipt-head"><span>Gerät</span><span>Status</span><span>Gekoppelt</span><span>Letzter HTTPS-Kontakt</span><span>Aktion</span></div>{deviceData.devices.map((device) => <div className="receipt-row" key={device.id}><span>{device.name}<small>{device.id.slice(0, 8)}</small></span><span>{device.status === "active" ? "Aktiv" : "Gesperrt"}</span><span>{formatChatTimestamp(device.pairedAt)}</span><span>{device.lastSeenAt ? formatChatTimestamp(device.lastSeenAt) : "Noch kein Abruf"}</span><span>{device.status === "active" ? <button className="outline" disabled={busy} onClick={() => void revokeDevice(device.id)}>Sperren</button> : "—"}</span></div>)}</div> : <p className="hint">Noch kein Buchungsgerät gekoppelt. Der einmalige Code überträgt den Geräte-Token ausschließlich an den Assistenten.</p>}<p className="hint">Der Assistent pollt nur kurzlebige <code>ready</code>-Aufträge. Claim setzt <code>in_progress</code>; ausschließlich ein sichtbarer N4-Erfolg setzt <code>posted</code>. Fehler und Timeout bleiben als <code>needs_review</code> gesperrt.</p></Card>
    <Card title="Barausgaben-Warteschlange">{status ? <p className="hint">{status}</p> : null}{cashExpenses.length ? <><div className="receipt-table"><div className="cashbook-row receipt-head"><span>Auswahl</span><span>Belegdatum</span><span>Beschreibung</span><span>Betrag</span><span>Firma</span><span>Status</span><span>Aktion</span></div>{cashExpenses.map((row) => <div className="cashbook-row" key={row.id}><span><input aria-label={`Barbeleg ${row.filename} auswählen`} type="checkbox" checked={selectedIds.has(row.receiptUploadId)} disabled={!row.selectable || busy} onChange={() => toggle(row.receiptUploadId)}/></span><span>{row.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${row.receiptDate}T00:00:00`)) : "Datum prüfen"}<small>Hochgeladen von: {row.uploadedBy ?? "Unbekannt"}<br/>Upload: {formatChatTimestamp(row.createdAt)}<br/>Aktualisiert: {formatChatTimestamp(row.updatedAt)}</small></span><span>{row.purpose ?? row.vendor ?? "Beschreibung prüfen"}<small>{row.filename}{row.lastError ? ` · ${row.lastError}` : ""}</small></span><span>{money(row.amountCents, row.currency)}</span><span>{titles[row.company]}</span><span>{row.handoffStatus === "prepared" ? "HTTPS-Auftrag bereit" : cashbookStatusLabel(row.status)}</span><span className="row-actions"><button className="outline" onClick={() => setPreviewReceipt({ id: row.receiptUploadId, filename: row.filename })}>Original / PDF</button><button className="outline" disabled={busy || Boolean(row.handoffStatus)} onClick={() => openEditor(row)}>Bearbeiten</button><button className="danger-button" disabled={busy || Boolean(row.handoffStatus)} onClick={() => void deleteCashReceipt(row)}>Löschen</button></span></div>)}</div><div className="cashbook-total"><div><b>{selectedIds.size} ausgewählt</b><span>{selectedIds.size ? "Summe der ausgewählten geprüften Barbelege" : "Keine Auswahl: Summe der offenen geprüften Liste"}</span><small>{uncheckedCount ? `${uncheckedCount} Betrag noch prüfen` : "Alle angezeigten Beträge geprüft"}</small></div><strong>{money(selectionTotal, "EUR")}</strong><button disabled={busy || selectedIds.size === 0 || cashExpenses.filter((row) => selectedIds.has(row.receiptUploadId)).some((row) => !row.selectable)} onClick={() => void startHandoff()}>Für enforePOS-Assistent bereitstellen</button></div></> : <p className="hint">Keine offenen Barbelege. Bereits erfolgreich gebuchte Belege stehen dauerhaft im Monatsarchiv.</p>}</Card>
    {editing ? <Card title="Barbeleg bearbeiten und erneut validieren"><p><b>{editing.filename}</b> · nur vor Übergabe/Buchung änderbar</p><div className="review-grid"><label>Belegdatum<input type="date" value={editDraft.receiptDate} disabled={busy} onChange={(event) => setEditDraft({ ...editDraft, receiptDate: event.target.value })}/></label><label>Lieferant / Beschreibung<input value={editDraft.vendor} disabled={busy} onChange={(event) => setEditDraft({ ...editDraft, vendor: event.target.value })}/></label><label>Betrag in EUR<input inputMode="decimal" value={editDraft.amount} disabled={busy} onChange={(event) => setEditDraft({ ...editDraft, amount: event.target.value })}/></label><label>Zahlungsart<select value={editDraft.paymentMethod} disabled={busy} onChange={(event) => setEditDraft({ ...editDraft, paymentMethod: event.target.value as NewReceiptPaymentMethod })}><option value="cash">Barzahlung</option><option value="bank_transfer">Banküberweisung</option><option value="debit_card">EC- / Debitkarte</option><option value="credit_card">Visa / Kreditkarte</option></select></label></div><div className="upload-actions"><button disabled={busy} onClick={() => void saveEdit()}>Geprüft übernehmen</button><button className="outline" disabled={busy} onClick={() => setEditing(null)}>Abbrechen</button></div><p className="hint">Bei Umstellung von Bar auf Bank oder Karte wird der Beleg sofort aus dieser Arbeitsliste entfernt und nach Konto & Karte verschoben.</p></Card> : null}
    <Card title="Gebuchte Barausgaben · Monatsarchiv"><label className="archive-month">Monat <input type="month" value={archiveMonth} onChange={(event) => setArchiveMonth(event.target.value)}/></label>{data?.bookedExpenses.length ? <div className="receipt-table"><div className="receipt-row receipt-head"><span>Belegdatum</span><span>Beschreibung</span><span>Betrag</span><span>Firma</span><span>Buchungs-Audit</span></div>{data.bookedExpenses.map((row) => <div className="receipt-row" key={row.id}><span>{row.receiptDate ? new Intl.DateTimeFormat("de-DE").format(new Date(`${row.receiptDate}T00:00:00`)) : "—"}<small>{row.filename}</small></span><span>{row.purpose ?? row.vendor ?? "—"}</span><span>{money(row.amountCents, row.currency)}</span><span>{titles[row.company]}</span><span>Gebucht {row.postedAt ? formatChatTimestamp(row.postedAt) : "Zeit prüfen"}<small>{row.externalReference ?? "Audit-Referenz prüfen"}</small></span></div>)}</div> : <p className="hint">In diesem Monat wurden noch keine Barausgaben durch ein bestätigtes N4-Ergebnis gebucht.</p>}</Card>
    <Card title="Übernommene Tagesabschlüsse">{data?.dailyClosures.length ? <div className="receipt-table"><div className="receipt-row receipt-head"><span>Geschäftstag</span><span>Bar</span><span>EC / Karte</span><span>Gutscheine</span><span>Gesamt</span></div>{data.dailyClosures.map((item) => <div className="receipt-row" key={item.id}><span>{new Intl.DateTimeFormat("de-DE").format(new Date(`${item.businessDate}T00:00:00`))}<small>{item.status}</small></span><span>{money(item.cashCents, item.currency)}</span><span>{money((item.ecCardCents ?? 0) + (item.otherCardCents ?? 0), item.currency)}</span><span>{money(item.voucherCents, item.currency)}</span><span>{money(item.totalCents, item.currency)}</span></div>)}</div> : <p className="hint">Noch kein abgeschlossener enforePOS-Geschäftstag ist live vorhanden. Deshalb zeigt die Kassenstand-Karte nur vorhandene Teilsummen.</p>}</Card>
    <ReceiptPreviewModal target={previewReceipt} onClose={() => setPreviewReceipt(null)}/>
  </section>;
}
function PersonalTasks({ toast }: { toast: (text: string) => void }) { const [newTask, setNewTask] = useState(""); const [ownTasks, setOwnTasks] = useState(["Checkliste vor dem Feierabend prüfen"]); const addTask = () => { const task = newTask.trim(); if (!task) return; setOwnTasks([...ownTasks, task]); setNewTask(""); toast("Persönliches To-do angelegt."); }; return <section className="grid two"><Card title="Heute · meine Aufgaben"><Task text="Reservierungsplan lesen" assignee="vom Chef zugeteilt"/><Task text="Arbeitsbereich vorbereiten" assignee="vom Chef zugeteilt"/>{ownTasks.map((task) => <Task key={task} text={task} assignee="mein persönliches To-do" kind="personal"/>)}</Card><Card title="Für mich selbst"><p>Hier kann jeder Mitarbeiter eigene Notizen und To-dos anlegen. Sie sind nicht Teil der öffentlichen Rangliste.</p><div className="composer"><input value={newTask} onChange={(e) => setNewTask(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addTask()} placeholder="Zum Beispiel: Morgen Lieferanten anrufen"/><button onClick={addTask}>+ To-do</button></div><button className="voice-button" onClick={() => toast("Spracheingabe für ein persönliches To-do wird in der Live-App gestartet.")}>🎙 To-do einsprechen</button><p className="hint">Persönliche To-dos können auf Wunsch auch mit einer Erinnerung versehen werden.</p></Card></section>; }
function Reservations({ toast }: { toast: (text: string) => void }) {
  const [weekStart, setWeekStart] = useState(new Date("2026-07-27T12:00:00"));
  const [selectedDate, setSelectedDate] = useState("2026-07-28");
  const [importName, setImportName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const addDays = (date: Date, days: number) => { const next = new Date(date); next.setDate(next.getDate() + days); return next; };
  const dayLabel = (date: Date) => new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" }).format(date);
  const toInputDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const reservations: Record<string, string[]> = { "2026-07-28": ["18:30 · Müller · 4 P.", "20:00 · Schneider · 2 P."], "2026-07-29": ["19:00 · Weber · 6 P."], "2026-07-31": ["18:00 · Gruppe Koch · 8 P."] };
  const selectDate = (value: string) => { setSelectedDate(value); const selected = new Date(`${value}T12:00:00`); setWeekStart(addDays(selected, -selected.getDay() + 1)); };
  return <section className="stack"><Card title="Reservierungsplan"><div className="reservation-tools"><button className="outline" onClick={() => setWeekStart(addDays(weekStart, -7))}>← Woche</button><label>Datum <input type="date" value={selectedDate} onChange={(e) => selectDate(e.target.value)} /></label><button className="outline" onClick={() => setWeekStart(addDays(weekStart, 7))}>Woche →</button></div><div className="week-grid">{Array.from({ length: 7 }, (_, i) => { const day = addDays(weekStart, i); const key = toInputDate(day); return <button className={`day-card ${selectedDate === key ? "selected" : ""}`} key={key} onClick={() => setSelectedDate(key)}><b>{dayLabel(day)}</b>{(reservations[key] || []).length ? (reservations[key] || []).map((entry) => <span key={entry}>{entry}</span>) : <small>Keine Reservierung</small>}</button>; })}</div></Card><section className="grid two"><Card title={`Details · ${new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "2-digit", month: "long" }).format(new Date(`${selectedDate}T12:00:00`))}`}>{(reservations[selectedDate] || []).length ? (reservations[selectedDate] || []).map((entry) => <div className="task" key={entry}><span className="check"/><div><b>{entry}</b><small>Sonderwünsche und Zusatzinfos beim Öffnen ergänzen</small></div></div>) : <p>Für diesen Tag sind noch keine Reservierungen eingetragen.</p>}<button onClick={() => toast("Neue Reservierung als Entwurf angelegt.")}>+ Reservierung eintragen</button></Card><Card title="Reservierung importieren"><p>Screenshot in WhatsApp speichern, dann hier auswählen. Die Live-App liest daraus Uhrzeit, Name, Personen, Wünsche und Zusatzinfos als Entwurf.</p><input ref={fileInput} className="file-input" type="file" accept="image/*" onChange={(e) => setImportName(e.target.files?.[0]?.name || "")} /><button onClick={() => fileInput.current?.click()}>Screenshot auswählen</button>{importName && <div className="import-ready"><b>{importName}</b><span>Als Reservierungsentwurf bereit</span><button onClick={() => toast("Der Entwurf wird in der Live-App automatisch ausgelesen und zur Prüfung geöffnet.")}>Entwurf prüfen</button></div>}<p className="hint">In dieser Vorschau wird das Bild noch nicht ausgelesen oder gespeichert.</p></Card></section></section>;
}
function PublicPresence({ toast }: { toast: (text: string) => void }) { return <section className="grid two"><Card title="Instagram · letzter Beitrag"><div className="social-preview"><span>Instagram</span><b>Der aktuelle Beitrag erscheint nach der Verbindung deines Business-Accounts hier.</b><small>Das Team kann ihn ansehen, aber nicht veröffentlichen oder ändern.</small></div><button onClick={() => toast("Instagram-Business-Verbindung als geschützter Live-Schritt vorgemerkt.")}>Instagram verbinden</button></Card><Card title="Google-Bewertungen"><div className="rating"><b>— / 5</b><span>Google-Bewertung</span><small>Wird nach der Verbindung mit dem Google-Business-Profil aktualisiert.</small></div><button onClick={() => toast("Google-Business-Profil-Verbindung als geschützter Live-Schritt vorgemerkt.")}>Google Business verbinden</button><p className="hint">Mitarbeitende sehen den aktuellen Stand; Antworten auf Bewertungen bleiben bei dir oder ausdrücklich freigegebenen Personen.</p></Card></section>; }
function Timesheet({ company, toast }: { company: Company; toast: (text: string) => void }) { const rows = company === "Apartments" ? [["Carmen", "82:30", "1 offen"], ["Kremena", "74:15", "0 offen"]] : [["Moritz", "126:30", "0"], ["Barbara", "118:00", "1"], ["Nathalie", "102:15", "0"]]; return <section className="stack"><Card title={company === "Apartments" ? "Arbeitszeit & Standort" : "Arbeitszeiterfassung"}><p>{company === "Apartments" ? "11:00: Startzeit und Standort. 15:00: Endzeit." : "17:00: tatsächliche Startzeit. 00:00: Endzeit. Mitarbeitende sehen nur ihre Aufforderung."}</p><button onClick={() => toast("Zeitkorrektur als Entwurf angelegt.")}>Zeit manuell ergänzen</button></Card><table><thead><tr><th>Mitarbeiter</th><th>Stunden</th><th>Offene Eingaben</th></tr></thead><tbody>{rows.map((row) => <tr key={row[0]}>{row.map((item) => <td key={item}>{item}</td>)}</tr>)}</tbody></table></section>; }
function Card({ title, children }: { title: string; children: React.ReactNode }) { return <article className="card"><h2>{title}</h2>{children}</article>; }
function Metric({ title, value }: { title: string; value: string }) { return <article className="metric"><span>{title}</span><b>{value}</b><small>Aktueller Stand</small></article>; }
function Task({ text, assignee, kind = "assigned" }: { text: string; assignee: string; kind?: "assigned" | "personal" }) { return <div className={`task ${kind}`}><span className="check"/><div><b>{text}</b><small>{assignee}</small></div><span>{kind === "personal" ? "Mein To-do" : "Zugewiesen"}</span></div>; }
