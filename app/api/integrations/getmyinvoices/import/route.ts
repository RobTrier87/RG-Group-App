import { env } from "cloudflare:workers";
import { asc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { extractCompanyLearningFeatures, findLearnedCompanyAssignment, recordLearnedRuleMatch } from "../../../../../db/company-assignment-rules";
import { suggestGetMyInvoicesCompany } from "../../../../../db/getmyinvoices-classification";
import { getDb } from "../../../../../db";
import { decryptIntegrationSecret } from "../../../../../db/integration-crypto";
import { parseReceiptDate } from "../../../../../db/receipt-extraction";
import {
  accountingDocumentFingerprints,
  accountingImportSettings,
  getMyInvoicesAttachments,
  getMyInvoicesDocumentInbox,
  getMyInvoicesImportState,
  integrationConnections,
} from "../../../../../db/schema";

type RuntimeEnv = typeof env & { RECEIPTS?: R2Bucket; INTEGRATION_ENCRYPTION_KEY?: string; DB?: D1Database };
type JsonRecord = Record<string, unknown>;
type GmiDocument = JsonRecord & { documentUid?: unknown; companyUid?: unknown; companyName?: unknown; documentType?: unknown; documentDate?: unknown; grossAmount?: unknown; currency?: unknown; filename?: unknown; dateTimeCreatedAt?: unknown; createdAt?: unknown; attachments?: unknown };
type GmiAttachment = JsonRecord & { attachmentUid?: unknown; fileName?: unknown; filename?: unknown };

const apiBase = "https://api.getmyinvoices.com/accounts/v3";
const documentsPerRun = 18;
const attachmentsPerRun = 20;
const maxFileSize = 25 * 1024 * 1024;

class GmiRateLimitError extends Error {
  constructor(message: string, readonly retryNotBefore: string) { super(message); }
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function numberValue(value: unknown) {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(",", ".")) : NaN;
  return Number.isFinite(number) ? number : null;
}

function amountCents(value: unknown) {
  const amount = numberValue(value);
  return amount !== null && amount >= 0 ? Math.round(amount * 100) : null;
}

function integerValue(value: unknown, fallback = 0) {
  const number = numberValue(value);
  return number !== null && Number.isInteger(number) ? number : fallback;
}

function records<T extends JsonRecord>(value: unknown): T[] {
  if (Array.isArray(value)) return value.filter((item): item is T => Boolean(item) && typeof item === "object");
  if (value && typeof value === "object") return [value as T];
  return [];
}

function safeFilename(name: string) {
  return name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "dokument.pdf";
}

function fileType(filename: string, supplied = "") {
  if (supplied && supplied !== "application/json" && supplied !== "application/octet-stream") return supplied.split(";")[0];
  const extension = filename.split(".").pop()?.toLowerCase();
  if (extension === "pdf") return "application/pdf";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "webp") return "image/webp";
  if (extension === "xml") return "application/xml";
  return "application/octet-stream";
}

function decodeBase64(value: string) {
  const normalized = value.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function sha256Hex(bytes: ArrayBuffer | Uint8Array) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

function attachmentCount(value: unknown) {
  return Array.isArray(value) ? value.length : Math.max(0, integerValue(value));
}

function accountId(accountLabel: string | null) {
  return accountLabel?.match(/\bG-(\d+(?:-\d+)*)\b/)?.[1] ?? "";
}

function retryDate(response: Response) {
  const raw = response.headers.get("Retry-After")?.trim() ?? "";
  const seconds = Number(raw);
  if (raw && Number.isFinite(seconds) && seconds >= 0) return new Date(Date.now() + Math.ceil(seconds) * 1000);
  const absolute = Date.parse(raw);
  return raw && Number.isFinite(absolute) && absolute > Date.now() ? new Date(absolute) : new Date(Date.now() + 60_000);
}

function providerMessage(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  const source = payload as { message?: unknown; detail?: unknown; errors?: Array<{ detail?: unknown }> };
  const candidate = source.errors?.find((item) => typeof item.detail === "string")?.detail ?? source.detail ?? source.message;
  return typeof candidate === "string" ? candidate.replace(/[\r\n\t]+/g, " ").replace(/[A-Za-z0-9+/=_-]{24,}/g, "[geschützt]").slice(0, 220) : "";
}

function headers(apiKey: string, id: string) {
  return { Accept: "application/json", "Content-Type": "application/json", "User-Agent": `RG-Group-Buchhaltung/1.0 G-${id}`, "X-API-KEY": apiKey };
}

async function request(apiKey: string, id: string, url: string) {
  let response: Response;
  try { response = await fetch(url, { method: "GET", headers: headers(apiKey, id) }); }
  catch { throw new Error("GetMyInvoices ist gerade nicht erreichbar. Der Importstand bleibt gespeichert."); }
  if (response.status === 429) {
    const retryNotBefore = retryDate(response).toISOString();
    throw new GmiRateLimitError("GetMyInvoices begrenzt die Abfragen. Der vollständige Import wird nach der vorgegebenen Wartezeit fortgesetzt.", retryNotBefore);
  }
  if (!response.ok) {
    const payload = await response.clone().json().catch(() => null);
    const detail = providerMessage(payload);
    if (response.status === 401 || response.status === 403) throw new Error("GetMyInvoices akzeptiert den gespeicherten API-Schlüssel nicht mehr. Bitte die Verbindung neu einrichten.");
    throw new Error(detail ? `GetMyInvoices meldet (HTTP ${response.status}): ${detail}` : `GetMyInvoices konnte ein Dokument nicht liefern (HTTP ${response.status}).`);
  }
  return response;
}

async function json(apiKey: string, id: string, url: string) {
  const response = await request(apiKey, id, url);
  return response.json().catch(() => ({})) as Promise<JsonRecord>;
}

async function documentBytes(apiKey: string, id: string, documentUid: string, detail: JsonRecord) {
  const embedded = text(detail.fileContent ?? detail.file_content);
  if (embedded) return { bytes: decodeBase64(embedded), suppliedType: "" };
  const response = await request(apiKey, id, `${apiBase}/documents/${encodeURIComponent(documentUid)}/file?fileExtra=ORIGINAL`);
  const suppliedType = response.headers.get("Content-Type") ?? "";
  if (suppliedType.includes("application/json")) {
    const payload = await response.json().catch(() => ({})) as JsonRecord;
    const encoded = text(payload.fileContent ?? payload.file_content ?? payload.content);
    if (!encoded) throw new Error("GetMyInvoices hat für dieses Dokument keine Originaldatei geliefert.");
    return { bytes: decodeBase64(encoded), suppliedType: "" };
  }
  return { bytes: new Uint8Array(await response.arrayBuffer()), suppliedType };
}

async function secret(connection: typeof integrationConnections.$inferSelect, runtime: RuntimeEnv) {
  try { return await decryptIntegrationSecret(connection.encryptedSecret ?? "", runtime.INTEGRATION_ENCRYPTION_KEY); }
  catch (error) { throw new Error(error instanceof Error ? error.message : "Die GetMyInvoices-Verbindung konnte nicht sicher gelesen werden."); }
}

function storagePrefix(company: string | null) {
  if (company === "Patisserie") return "patisserie-gmbh";
  if (company === "Restaurant") return "robertinos-tapasbar";
  if (company === "Apartments") return "city-apartments";
  return "admin-pruefung";
}

function documentStorageKey(folder: string, date: string | null, documentUid: string, filename: string) {
  const month = date?.match(/^\d{4}-\d{2}/)?.[0] ?? "datum-unbekannt";
  return `buchhaltung/getmyinvoices/${folder}/${month}/${documentUid}-${safeFilename(filename)}`;
}

function reassignedStorageKey(storageKey: string, folder: string) {
  return storageKey.replace(/^(buchhaltung\/getmyinvoices\/)[^/]+\//, `$1${folder}/`);
}

async function copyStoredObject(bucket: R2Bucket, currentKey: string, nextKey: string) {
  if (currentKey === nextKey) return;
  const source = await bucket.get(currentKey);
  if (!source) throw new Error("Ein bereits importiertes Original wurde im geschützten Speicher nicht gefunden.");
  const sourceMetadata = source as unknown as { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> };
  await bucket.put(nextKey, source.body, { httpMetadata: sourceMetadata.httpMetadata, customMetadata: sourceMetadata.customMetadata });
}

async function reclassifyExistingReviews(db: ReturnType<typeof getDb>, bucket: R2Bucket) {
  const candidates = (await db.select().from(getMyInvoicesDocumentInbox).orderBy(asc(getMyInvoicesDocumentInbox.id)).limit(500))
    .filter((record) => record.assignmentStatus === "review_required" && !record.company && Boolean(record.storageKey))
    .slice(0, 30);
  let reclassified = 0;
  for (const record of candidates) {
    const assignment = suggestGetMyInvoicesCompany([record.filename], record.vendor ?? record.externalCompanyName);
    if (assignment.status !== "suggested" || !assignment.company || !record.storageKey) continue;
    const attachments = await db.select().from(getMyInvoicesAttachments).where(eq(getMyInvoicesAttachments.documentInboxId, record.id));
    const copies = [{ current: record.storageKey, next: reassignedStorageKey(record.storageKey, assignment.folder) }, ...attachments.map((attachment) => ({ current: attachment.storageKey, next: reassignedStorageKey(attachment.storageKey, assignment.folder) }))];
    try {
      for (const copy of copies) await copyStoredObject(bucket, copy.current, copy.next);
      for (const attachment of attachments) await db.update(getMyInvoicesAttachments).set({ storageKey: reassignedStorageKey(attachment.storageKey, assignment.folder) }).where(eq(getMyInvoicesAttachments.id, attachment.id));
      await db.update(getMyInvoicesDocumentInbox).set({ company: assignment.company, storageKey: reassignedStorageKey(record.storageKey, assignment.folder), assignmentStatus: assignment.status, assignmentReason: assignment.reason }).where(eq(getMyInvoicesDocumentInbox.id, record.id));
      if (record.contentHash) await db.update(accountingDocumentFingerprints).set({ canonicalStorageKey: reassignedStorageKey(record.storageKey, assignment.folder) }).where(eq(accountingDocumentFingerprints.sha256, record.contentHash));
      for (const copy of copies) if (copy.current !== copy.next) await bucket.delete(copy.current).catch(() => undefined);
      reclassified += 1;
    } catch {
      await db.update(getMyInvoicesDocumentInbox).set({ company: record.company, storageKey: record.storageKey, assignmentStatus: record.assignmentStatus, assignmentReason: record.assignmentReason }).where(eq(getMyInvoicesDocumentInbox.id, record.id)).catch(() => undefined);
      for (const attachment of attachments) await db.update(getMyInvoicesAttachments).set({ storageKey: attachment.storageKey }).where(eq(getMyInvoicesAttachments.id, attachment.id)).catch(() => undefined);
      if (record.contentHash) await db.update(accountingDocumentFingerprints).set({ canonicalStorageKey: record.storageKey }).where(eq(accountingDocumentFingerprints.sha256, record.contentHash)).catch(() => undefined);
      for (const copy of copies) if (copy.current !== copy.next) await bucket.delete(copy.next).catch(() => undefined);
    }
  }
  return reclassified;
}

async function importPendingAttachments(db: ReturnType<typeof getDb>, bucket: R2Bucket, apiKey: string, id: string) {
  const pending = (await db.select().from(getMyInvoicesDocumentInbox).orderBy(asc(getMyInvoicesDocumentInbox.id)).limit(500))
    .find((record) => record.attachmentsImported < record.attachmentCount && !["download_failed", "attachment_failed"].includes(record.assignmentStatus));
  if (!pending) return { imported: 0, pending: false };
  const list = await json(apiKey, id, `${apiBase}/documents/${encodeURIComponent(pending.externalDocumentId)}/attachments`);
  const providerAttachments = records<GmiAttachment>(list.records);
  const existing = new Set((await db.select({ externalAttachmentId: getMyInvoicesAttachments.externalAttachmentId }).from(getMyInvoicesAttachments).where(eq(getMyInvoicesAttachments.documentInboxId, pending.id))).map((item) => item.externalAttachmentId));
  const missing = providerAttachments.filter((item) => !existing.has(text(item.attachmentUid))).slice(0, attachmentsPerRun);
  let imported = 0;
  const errors: string[] = [];
  for (const attachment of missing) {
    const attachmentUid = text(attachment.attachmentUid);
    if (!attachmentUid) {
      errors.push("Eine Anlage hat keine eindeutige GetMyInvoices-Kennung.");
      continue;
    }
    try {
      const payload = await json(apiKey, id, `${apiBase}/documents/${encodeURIComponent(pending.externalDocumentId)}/attachments/${encodeURIComponent(attachmentUid)}`);
      const metadata = payload.meta_data && typeof payload.meta_data === "object" ? payload.meta_data as JsonRecord : {};
      const filename = text(metadata.filename ?? attachment.fileName ?? attachment.filename) || `anlage-${attachmentUid}`;
      const encoded = text(payload.fileContent ?? payload.file_content);
      if (!encoded) throw new Error(`Anlage „${filename}“ enthält keine abrufbare Datei.`);
      const bytes = decodeBase64(encoded);
      if (!bytes.byteLength || bytes.byteLength > maxFileSize) throw new Error(`Anlage „${filename}“ ist leer oder größer als 25 MB.`);
      const contentHash = await sha256Hex(bytes);
      const storageKey = `${documentStorageKey(storagePrefix(pending.company), pending.receiptDate, pending.externalDocumentId, pending.filename)}-anlagen/${attachmentUid}-${safeFilename(filename)}`;
      const type = fileType(filename);
      await bucket.put(storageKey, bytes, { httpMetadata: { contentType: type }, customMetadata: { source: "getmyinvoices", documentUid: pending.externalDocumentId, attachmentUid } });
      await db.insert(getMyInvoicesAttachments).values({ documentInboxId: pending.id, externalAttachmentId: attachmentUid, filename, storageKey, contentType: type, sizeBytes: bytes.byteLength, contentHash, createdAt: new Date().toISOString() })
        .onConflictDoNothing({ target: [getMyInvoicesAttachments.documentInboxId, getMyInvoicesAttachments.externalAttachmentId] });
      imported += 1;
    } catch (error) {
      if (error instanceof GmiRateLimitError) throw error;
      errors.push(error instanceof Error ? error.message : `Anlage ${attachmentUid} konnte nicht übernommen werden.`);
    }
  }
  const importedTotal = (await db.select({ externalAttachmentId: getMyInvoicesAttachments.externalAttachmentId }).from(getMyInvoicesAttachments).where(eq(getMyInvoicesAttachments.documentInboxId, pending.id))).length;
  const attachmentCount = providerAttachments.length;
  await db.update(getMyInvoicesDocumentInbox).set({
    attachmentCount,
    attachmentsImported: importedTotal,
    ...(errors.length ? { assignmentStatus: "attachment_failed", assignmentReason: `Technische Anlagenprüfung erforderlich: ${errors[0]}`.slice(0, 420) } : {}),
  }).where(eq(getMyInvoicesDocumentInbox.id, pending.id));
  return { imported, pending: !errors.length && importedTotal < attachmentCount };
}

async function importDocument(db: ReturnType<typeof getDb>, bucket: R2Bucket, apiKey: string, id: string, source: GmiDocument, userId: number) {
  const documentUid = text(source.documentUid);
  const filename = text(source.filename) || `getmyinvoices-${documentUid}.pdf`;
  const detail = await json(apiKey, id, `${apiBase}/documents/${encodeURIComponent(documentUid)}?readableText=true&includeDocument=true&loadLineItems=false`);
  const metadata = detail.meta_data && typeof detail.meta_data === "object" ? detail.meta_data as GmiDocument : source;
  const receiptDate = parseReceiptDate(metadata.documentDate ?? source.documentDate);
  const vendor = text(metadata.companyName ?? source.companyName) || null;
  const grossAmountCents = amountCents(metadata.grossAmount ?? source.grossAmount);
  const currency = /^[A-Z]{3}$/.test(text(metadata.currency ?? source.currency).toUpperCase()) ? text(metadata.currency ?? source.currency).toUpperCase() : "EUR";
  const readableContent = detail.readableContent ?? detail.readable_content;
  const learningFeatures = extractCompanyLearningFeatures(metadata, readableContent, vendor);
  const learned = await findLearnedCompanyAssignment(db, learningFeatures);
  const fixedAssignment = suggestGetMyInvoicesCompany([
    detail.readableContent,
    detail.readable_content,
    metadata.note,
    metadata.recipient,
    metadata.recipientName,
    metadata.customer,
    metadata.customerName,
    metadata.client,
    metadata.clientName,
    metadata.invoiceRecipient,
    metadata.companyAddress,
    ...(Array.isArray(metadata.tags) ? metadata.tags : []),
    filename,
  ], vendor);
  const assignment = learned.status === "matched" ? {
    company: learned.company,
    status: "rule_suggested",
    reason: `Gelernte, vom Admin bestätigte Regel #${learned.rule.id}: ${learned.rule.confidenceBasis} Vor der Buchung bleibt die Einzelprüfung erforderlich.`,
    folder: storagePrefix(learned.company),
    matchedRuleId: learned.rule.id,
  } : learned.status === "conflict" ? {
    company: null,
    status: "review_required",
    reason: learned.reason,
    folder: "admin-pruefung",
    matchedRuleId: null,
  } : { ...fixedAssignment, matchedRuleId: null };
  const { bytes, suppliedType } = await documentBytes(apiKey, id, documentUid, detail);
  if (!bytes.byteLength || bytes.byteLength > maxFileSize) throw new Error(`„${filename}“ ist leer oder größer als 25 MB und wurde zur technischen Prüfung markiert.`);
  const contentHash = await sha256Hex(bytes);
  const type = fileType(filename, suppliedType);
  const storageKey = documentStorageKey(assignment.folder, receiptDate, documentUid, filename);
  const existingFingerprint = await db.select().from(accountingDocumentFingerprints).where(eq(accountingDocumentFingerprints.sha256, contentHash)).limit(1);
  const expectedAttachmentCount = attachmentCount(metadata.attachments ?? source.attachments);
  const now = new Date().toISOString();
  if (existingFingerprint.length) {
    await db.insert(getMyInvoicesDocumentInbox).values({
      externalDocumentId: documentUid,
      externalCompanyId: text(metadata.companyUid ?? source.companyUid) || null,
      externalCompanyName: vendor,
      documentType: text(metadata.documentType ?? source.documentType) || null,
      sourceUpdatedAt: text(metadata.dateTimeCreatedAt ?? source.dateTimeCreatedAt ?? metadata.createdAt ?? source.createdAt) || null,
      filename,
      storageKey: null,
      contentType: type,
      sizeBytes: bytes.byteLength,
      contentHash,
      receiptDate,
      vendor,
      grossAmountCents,
      currency,
      extractionStatus: receiptDate && vendor && grossAmountCents !== null ? "complete" : "review",
      company: assignment.company,
      assignmentStatus: "duplicate",
      assignmentReason: "Datei ist bereits über eine andere Quelle vorhanden und wird nicht doppelt gespeichert oder gebucht.",
      recipientName: learningFeatures.recipientName || null,
      customerReference: learningFeatures.customerReference || null,
      contractReference: learningFeatures.contractReference || null,
      recipientAddress: learningFeatures.recipientAddress || null,
      recipientVatId: learningFeatures.recipientVatId || null,
      matchedRuleId: assignment.matchedRuleId,
      assignedBy: userId,
      assignedAt: now,
      attachmentCount: expectedAttachmentCount,
      attachmentsImported: 0,
      createdAt: now,
    }).onConflictDoNothing({ target: getMyInvoicesDocumentInbox.externalDocumentId });
    return { duplicate: true, review: true };
  }
  await bucket.put(storageKey, bytes, { httpMetadata: { contentType: type }, customMetadata: { source: "getmyinvoices", documentUid, companyFolder: assignment.folder } });
  let fingerprintId: number | null = null;
  try {
    const [fingerprint] = await db.insert(accountingDocumentFingerprints).values({ sha256: contentHash, canonicalProvider: "getmyinvoices", canonicalStorageKey: storageKey, createdAt: now })
      .onConflictDoNothing({ target: accountingDocumentFingerprints.sha256 }).returning({ id: accountingDocumentFingerprints.id });
    if (!fingerprint) {
      await bucket.delete(storageKey);
      await db.insert(getMyInvoicesDocumentInbox).values({ externalDocumentId: documentUid, externalCompanyId: text(metadata.companyUid ?? source.companyUid) || null, externalCompanyName: vendor, documentType: text(metadata.documentType ?? source.documentType) || null, sourceUpdatedAt: text(metadata.dateTimeCreatedAt ?? source.dateTimeCreatedAt ?? metadata.createdAt ?? source.createdAt) || null, filename, storageKey: null, contentType: type, sizeBytes: bytes.byteLength, contentHash, receiptDate, vendor, grossAmountCents, currency, extractionStatus: "review", company: assignment.company, assignmentStatus: "duplicate", assignmentReason: "Datei ist bereits vorhanden und wird nicht doppelt gespeichert.", recipientName: learningFeatures.recipientName || null, customerReference: learningFeatures.customerReference || null, contractReference: learningFeatures.contractReference || null, recipientAddress: learningFeatures.recipientAddress || null, recipientVatId: learningFeatures.recipientVatId || null, matchedRuleId: assignment.matchedRuleId, attachmentCount: expectedAttachmentCount, attachmentsImported: 0, createdAt: now }).onConflictDoNothing({ target: getMyInvoicesDocumentInbox.externalDocumentId });
      return { duplicate: true, review: true };
    }
    fingerprintId = fingerprint.id;
    await db.insert(getMyInvoicesDocumentInbox).values({
      externalDocumentId: documentUid,
      externalCompanyId: text(metadata.companyUid ?? source.companyUid) || null,
      externalCompanyName: vendor,
      documentType: text(metadata.documentType ?? source.documentType) || null,
      sourceUpdatedAt: text(metadata.dateTimeCreatedAt ?? source.dateTimeCreatedAt ?? metadata.createdAt ?? source.createdAt) || null,
      filename,
      storageKey,
      contentType: type,
      sizeBytes: bytes.byteLength,
      contentHash,
      receiptDate,
      vendor,
      grossAmountCents,
      currency,
      extractionStatus: receiptDate && vendor && grossAmountCents !== null ? "complete" : "review",
      company: assignment.company,
      assignmentStatus: assignment.status,
      assignmentReason: assignment.reason,
      recipientName: learningFeatures.recipientName || null,
      customerReference: learningFeatures.customerReference || null,
      contractReference: learningFeatures.contractReference || null,
      recipientAddress: learningFeatures.recipientAddress || null,
      recipientVatId: learningFeatures.recipientVatId || null,
      matchedRuleId: assignment.matchedRuleId,
      attachmentCount: expectedAttachmentCount,
      attachmentsImported: 0,
      createdAt: now,
    });
    if (assignment.matchedRuleId) await recordLearnedRuleMatch(db, assignment.matchedRuleId);
    return { duplicate: false, review: assignment.status === "review_required" };
  } catch (error) {
    await bucket.delete(storageKey).catch(() => undefined);
    if (fingerprintId) await db.delete(accountingDocumentFingerprints).where(eq(accountingDocumentFingerprints.id, fingerprintId)).catch(() => undefined);
    throw error;
  }
}

export async function POST(requestObject: Request) {
  const user = await getSessionUser(requestObject);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen den GetMyInvoices-Gesamtimport starten." }, { status: 403 });
  const payload = await requestObject.json().catch(() => ({})) as { action?: unknown };
  const action = payload.action === "start" ? "start" : "continue";
  const runtime = env as RuntimeEnv;
  const db = getDb();
  const [sourceChoice, connection] = await Promise.all([
    db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1),
    db.select().from(integrationConnections).where(eq(integrationConnections.provider, "getmyinvoices")).limit(1),
  ]);
  if (sourceChoice[0]?.activeProvider !== "getmyinvoices") return Response.json({ error: "GetMyInvoices ist noch nicht als alleinige Buchhaltungsquelle aktiviert." }, { status: 409 });
  if (!connection[0]?.encryptedSecret || connection[0].status !== "connected") return Response.json({ error: "Bitte die GetMyInvoices-Verbindung zuerst erfolgreich prüfen." }, { status: 409 });
  const id = accountId(connection[0].accountLabel);
  if (!id) return Response.json({ error: "Die vollständige GetMyInvoices-Kontonummer fehlt." }, { status: 409 });
  const bucket = runtime.RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
  const apiKey = await secret(connection[0], runtime).catch((error) => "");
  if (!apiKey) return Response.json({ error: "Die GetMyInvoices-Verbindung konnte nicht sicher gelesen werden." }, { status: 503 });
  const now = new Date().toISOString();
  if (action === "start") {
    await db.insert(getMyInvoicesImportState).values({ id: 1, status: "running", currentPage: 1, processedDocuments: 0, importedDocuments: 0, importedAttachments: 0, duplicateDocuments: 0, reviewDocuments: 0, retryNotBefore: null, lastError: null, startedAt: now, completedAt: null, updatedAt: now })
      .onConflictDoUpdate({ target: getMyInvoicesImportState.id, set: { status: "running", currentPage: 1, maxPages: null, totalDocuments: null, processedDocuments: 0, importedDocuments: 0, importedAttachments: 0, duplicateDocuments: 0, reviewDocuments: 0, retryNotBefore: null, lastError: null, startedAt: now, completedAt: null, updatedAt: now } });
  } else {
    const [current] = await db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1);
    if (!current) await db.insert(getMyInvoicesImportState).values({ id: 1, status: "running", currentPage: 1, processedDocuments: 0, importedDocuments: 0, importedAttachments: 0, duplicateDocuments: 0, reviewDocuments: 0, startedAt: now, updatedAt: now });
    else if (current.retryNotBefore && new Date(current.retryNotBefore).getTime() > Date.now()) return Response.json({ error: current.lastError ?? "GetMyInvoices ist vorübergehend begrenzt.", retryNotBefore: current.retryNotBefore }, { status: 429 });
  }
  if (!runtime.DB) return Response.json({ error: "Die Integrationsdatenbank ist nicht verfügbar." }, { status: 503 });
  const staleBefore = new Date(Date.now() - 3 * 60_000).toISOString();
  const lock = await runtime.DB.prepare("UPDATE getmyinvoices_import_state SET status = 'importing', updated_at = ? WHERE id = 1 AND (status != 'importing' OR updated_at < ?)").bind(now, staleBefore).run();
  if (!lock.meta.changes) return Response.json({ error: "Der GetMyInvoices-Import läuft bereits. Es wird kein Doppelaufruf gestartet." }, { status: 409 });

  try {
    const [state] = await db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1);
    // Learned rules are deliberately applied only while importing a new
    // external document. The existing 533 originals and their assignments are
    // never bulk-reclassified by this path.
    const reclassified = 0;
    const attachmentResult = await importPendingAttachments(db, bucket, apiKey, id);
    if (attachmentResult.pending || attachmentResult.imported > 0) {
      await db.update(getMyInvoicesImportState).set({ status: "running", importedAttachments: state.importedAttachments + attachmentResult.imported, lastError: null, retryNotBefore: null, updatedAt: new Date().toISOString() }).where(eq(getMyInvoicesImportState.id, 1));
      const [progress] = await db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1);
      return Response.json({ done: false, recommendedDelaySeconds: 25, progress, summary: `${attachmentResult.imported} Anlage${attachmentResult.imported === 1 ? "" : "n"} wurden vollständig übernommen.${reclassified ? ` ${reclassified} sichere Firmenzuordnung${reclassified === 1 ? "" : "en"} wurde${reclassified === 1 ? "" : "n"} nachgeführt.` : ""} Der Gesamtimport läuft weiter.` });
    }

    if (state.maxPages !== null && state.currentPage > state.maxPages) {
      const completedAt = new Date().toISOString();
      await db.update(getMyInvoicesImportState).set({ status: "completed", completedAt, retryNotBefore: null, lastError: null, updatedAt: completedAt }).where(eq(getMyInvoicesImportState.id, 1));
      const [progress] = await db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1);
      return Response.json({ done: true, progress, summary: "Der vollständige GetMyInvoices-Import ist abgeschlossen. Unklare Firmenzuordnungen warten auf die Admin-Prüfung." });
    }

    const page = Math.max(1, state.currentPage);
    const listUrl = new URL(`${apiBase}/documents`);
    listUrl.searchParams.set("archivedFilter", "1");
    listUrl.searchParams.set("perPage", "100");
    listUrl.searchParams.set("pageNumber", String(page));
    const list = await json(apiKey, id, listUrl.toString());
    const providerDocuments = records<GmiDocument>(list.records);
    const maxPages = Math.max(1, integerValue(list.maxPages, 1));
    const totalDocuments = Math.max(providerDocuments.length, integerValue(list.totalCount, providerDocuments.length));
    const existing = new Set((await db.select({ externalDocumentId: getMyInvoicesDocumentInbox.externalDocumentId }).from(getMyInvoicesDocumentInbox)).map((record) => record.externalDocumentId));
    const candidates = providerDocuments.filter((record) => text(record.documentUid) && !existing.has(text(record.documentUid)));
    const batch = candidates.slice(0, documentsPerRun);
    let imported = 0;
    let duplicates = 0;
    let review = 0;
    let failed = 0;
    const errors: string[] = [];
    for (const source of batch) {
      try {
        const result = await importDocument(db, bucket, apiKey, id, source, user.id);
        imported += result.duplicate ? 0 : 1;
        duplicates += result.duplicate ? 1 : 0;
        review += result.review ? 1 : 0;
      } catch (error) {
        if (error instanceof GmiRateLimitError) throw error;
        const message = error instanceof Error ? error.message : "Ein GetMyInvoices-Dokument konnte nicht übernommen werden.";
        errors.push(message);
        const documentUid = text(source.documentUid);
        if (documentUid) {
          const filename = text(source.filename) || `getmyinvoices-${documentUid}`;
          const assignment = suggestGetMyInvoicesCompany([filename], text(source.companyName));
          await db.insert(getMyInvoicesDocumentInbox).values({
            externalDocumentId: documentUid,
            externalCompanyId: text(source.companyUid) || null,
            externalCompanyName: text(source.companyName) || null,
            documentType: text(source.documentType) || null,
            sourceUpdatedAt: text(source.dateTimeCreatedAt ?? source.createdAt) || null,
            filename,
            storageKey: null,
            receiptDate: parseReceiptDate(source.documentDate),
            vendor: text(source.companyName) || null,
            grossAmountCents: amountCents(source.grossAmount),
            currency: /^[A-Z]{3}$/.test(text(source.currency).toUpperCase()) ? text(source.currency).toUpperCase() : "EUR",
            extractionStatus: "review",
            company: assignment.company,
            assignmentStatus: "download_failed",
            assignmentReason: `Technische Prüfung erforderlich: ${message}`.slice(0, 420),
            attachmentCount: attachmentCount(source.attachments),
            attachmentsImported: 0,
            createdAt: new Date().toISOString(),
          }).onConflictDoNothing({ target: getMyInvoicesDocumentInbox.externalDocumentId });
          failed += 1;
          review += 1;
        }
      }
    }
    const processed = imported + duplicates + failed;
    const pageFinished = candidates.length <= batch.length;
    const nextPage = pageFinished ? page + 1 : page;
    const updatedAt = new Date().toISOString();
    await db.update(getMyInvoicesImportState).set({
      status: "running",
      currentPage: nextPage,
      maxPages,
      totalDocuments,
      processedDocuments: state.processedDocuments + processed,
      importedDocuments: state.importedDocuments + imported,
      duplicateDocuments: state.duplicateDocuments + duplicates,
      reviewDocuments: state.reviewDocuments + review,
      lastError: errors[0] ?? null,
      retryNotBefore: null,
      updatedAt,
    }).where(eq(getMyInvoicesImportState.id, 1));
    await db.update(integrationConnections).set({ lastSyncedAt: updatedAt, lastError: errors[0] ?? null, updatedAt }).where(eq(integrationConnections.id, connection[0].id));
    const [progress] = await db.select().from(getMyInvoicesImportState).where(eq(getMyInvoicesImportState.id, 1)).limit(1);
    return Response.json({ done: false, recommendedDelaySeconds: errors.length ? 45 : 25, progress, errors: errors.slice(0, 5), summary: `${imported} Dokument${imported === 1 ? "" : "e"} übernommen, ${duplicates} Dublette${duplicates === 1 ? "" : "n"} erkannt.${reclassified ? ` ${reclassified} sichere Firmenzuordnung${reclassified === 1 ? "" : "en"} wurde${reclassified === 1 ? "" : "n"} nachgeführt.` : ""} Der Gesamtimport wird fortgesetzt.` });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Der GetMyInvoices-Import konnte nicht fortgesetzt werden.";
    const retryNotBefore = error instanceof GmiRateLimitError ? error.retryNotBefore : null;
    await db.update(getMyInvoicesImportState).set({ status: retryNotBefore ? "rate_limited" : "error", retryNotBefore, lastError: message, updatedAt: new Date().toISOString() }).where(eq(getMyInvoicesImportState.id, 1));
    await db.update(integrationConnections).set({ lastError: message, retryNotBefore, status: retryNotBefore ? "rate_limited" : "connected", updatedAt: new Date().toISOString() }).where(eq(integrationConnections.id, connection[0].id));
    return Response.json({ error: message, retryNotBefore }, { status: retryNotBefore ? 429 : 502 });
  }
}
