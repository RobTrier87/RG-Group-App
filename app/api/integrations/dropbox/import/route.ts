import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { suggestDropboxCompany } from "../../../../../db/dropbox-classification";
import { getDb } from "../../../../../db";
import { decryptIntegrationSecret, encryptIntegrationSecret } from "../../../../../db/integration-crypto";
import { extractReceipt } from "../../../../../db/receipt-extraction";
import { accountingDocumentFingerprints, accountingImportSettings, dropboxDocumentInbox, integrationConnections } from "../../../../../db/schema";

type RuntimeEnv = typeof env & {
  RECEIPTS?: R2Bucket;
  OPENAI_API_KEY?: string;
  INTEGRATION_ENCRYPTION_KEY?: string;
  DROPBOX_APP_KEY?: string;
  DROPBOX_APP_SECRET?: string;
};
type DropboxToken = { access_token?: string; refresh_token?: string; expires_in?: number; account_id?: string };
type DropboxFile = { ".tag": "file"; id: string; name: string; path_display?: string; path_lower?: string; size?: number; client_modified?: string };
type DropboxListResult = { entries?: Array<DropboxFile | { ".tag": string }>; cursor?: string; has_more?: boolean; error_summary?: string };

const maxFileSize = 25 * 1024 * 1024;
const maxFilesPerRun = 20;
const allowedExtensions = new Set(["jpg", "jpeg", "png", "webp", "pdf"]);

function safeFilename(name: string) {
  return name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "beleg";
}

function contentType(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  if (extension === "pdf") return "application/pdf";
  if (extension === "png") return "image/png";
  if (extension === "webp") return "image/webp";
  return "image/jpeg";
}

async function sha256Hex(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

function isSupportedFile(file: DropboxFile) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return allowedExtensions.has(extension) && Number(file.size ?? 0) > 0 && Number(file.size ?? 0) <= maxFileSize;
}

async function accessToken(connection: typeof integrationConnections.$inferSelect, runtime: RuntimeEnv) {
  let token: DropboxToken;
  try {
    token = JSON.parse(await decryptIntegrationSecret(connection.encryptedSecret ?? "", runtime.INTEGRATION_ENCRYPTION_KEY)) as DropboxToken;
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Die Dropbox-Verbindung konnte nicht sicher gelesen werden.");
  }
  if (token.refresh_token) {
    if (!runtime.DROPBOX_APP_KEY || !runtime.DROPBOX_APP_SECRET) throw new Error("Die sicheren Dropbox-App-Zugangsdaten fehlen auf dem Server.");
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: token.refresh_token,
      client_id: runtime.DROPBOX_APP_KEY,
      client_secret: runtime.DROPBOX_APP_SECRET,
    });
    const response = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
    const refreshed = await response.json().catch(() => ({})) as DropboxToken & { error_description?: string };
    if (!response.ok || !refreshed.access_token) throw new Error("Dropbox konnte das Lesetoken nicht erneuern. Bitte die Verbindung einmal neu autorisieren.");
    token = { ...token, ...refreshed };
    const encryptedSecret = await encryptIntegrationSecret(JSON.stringify(token), runtime.INTEGRATION_ENCRYPTION_KEY);
    await getDb().update(integrationConnections).set({ encryptedSecret, lastError: null, updatedAt: new Date().toISOString() }).where(eq(integrationConnections.id, connection.id));
  }
  if (!token.access_token) throw new Error("Die Dropbox-Verbindung enthält kein gültiges Lesetoken. Bitte neu autorisieren.");
  return token.access_token;
}

async function listFolder(token: string) {
  const files: DropboxFile[] = [];
  let ignored = 0;
  let cursor = "";
  let hasMore = false;
  for (let page = 0; page < 20; page += 1) {
    const endpoint = cursor ? "https://api.dropboxapi.com/2/files/list_folder/continue" : "https://api.dropboxapi.com/2/files/list_folder";
    const body = cursor ? { cursor } : { path: "/Roh im Pott", recursive: true, include_deleted: false, include_non_downloadable_files: false, limit: 200 };
    const response = await fetch(endpoint, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({})) as DropboxListResult;
    if (!response.ok) {
      const requestId = response.headers.get("X-Dropbox-Request-Id");
      throw new Error(response.status === 409
        ? "Der Dropbox-Ordner „Roh im Pott“ wurde nicht gefunden oder ist für dieses Konto nicht freigegeben."
        : `Dropbox konnte den Rohordner nicht lesen${requestId ? ` (Anfrage ${requestId})` : ""}.`);
    }
    for (const entry of result.entries ?? []) {
      if (entry[".tag"] !== "file") continue;
      if (isSupportedFile(entry as DropboxFile)) files.push(entry as DropboxFile);
      else ignored += 1;
    }
    cursor = result.cursor ?? "";
    hasMore = Boolean(result.has_more);
    if (!hasMore || !cursor) break;
  }
  files.sort((left, right) => String(right.client_modified ?? "").localeCompare(String(left.client_modified ?? "")));
  return { files, ignored, truncated: hasMore };
}

async function downloadFile(token: string, file: DropboxFile) {
  const response = await fetch("https://content.dropboxapi.com/2/files/download", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Dropbox-API-Arg": JSON.stringify({ path: file.id }) },
  });
  if (!response.ok) throw new Error(`„${file.name}“ konnte nicht lesend aus Dropbox abgerufen werden.`);
  return response.arrayBuffer();
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen den Dropbox-Rohordner einlesen." }, { status: 403 });
  const runtime = env as RuntimeEnv;
  const db = getDb();
  const [sourceChoice] = await db.select().from(accountingImportSettings).where(eq(accountingImportSettings.id, 1)).limit(1);
  if (sourceChoice?.activeProvider !== "dropbox") return Response.json({ error: "Die Belegquelle ist noch nicht auf Dropbox festgelegt. Dadurch werden parallele Dropbox- und GetMyInvoices-Importe verhindert." }, { status: 409 });
  if (!runtime.DROPBOX_APP_KEY || !runtime.DROPBOX_APP_SECRET) return Response.json({ error: "Die sicheren Dropbox-App-Zugangsdaten fehlen noch auf dem Server." }, { status: 503 });
  const bucket = runtime.RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
  const [connection] = await db.select().from(integrationConnections).where(eq(integrationConnections.provider, "dropbox")).limit(1);
  if (!connection?.encryptedSecret || connection.status !== "connected") return Response.json({ error: "Bitte Dropbox zuerst bewusst autorisieren." }, { status: 409 });

  try {
    const token = await accessToken(connection, runtime);
    const listing = await listFolder(token);
    const existing = new Set((await db.select({ dropboxFileId: dropboxDocumentInbox.dropboxFileId }).from(dropboxDocumentInbox)).map((record) => record.dropboxFileId));
    const candidates = listing.files.filter((file) => !existing.has(file.id));
    const batch = candidates.slice(0, maxFilesPerRun);
    let imported = 0;
    let skippedContentDuplicates = 0;
    const errors: string[] = [];

    for (const source of batch) {
      const storageKey = `buchhaltung/dropbox-vorschau/${crypto.randomUUID()}-${safeFilename(source.name)}`;
      let stored = false;
      let fingerprintId: number | null = null;
      try {
        const bytes = await downloadFile(token, source);
        const contentHash = await sha256Hex(bytes);
        const type = contentType(source.name);
        const file = new File([bytes], source.name, { type });
        const extraction = await extractReceipt(file, runtime.OPENAI_API_KEY);
        const suggestion = suggestDropboxCompany(`${source.path_display ?? source.path_lower ?? ""} ${source.name}`);
        await bucket.put(storageKey, bytes, {
          httpMetadata: { contentType: type },
          customMetadata: { source: "dropbox", dropboxFileId: source.id, sourcePath: source.path_display ?? source.path_lower ?? source.name },
        });
        stored = true;
        const [fingerprint] = await db.insert(accountingDocumentFingerprints).values({
          sha256: contentHash,
          canonicalProvider: "dropbox",
          canonicalStorageKey: storageKey,
          createdAt: new Date().toISOString(),
        }).onConflictDoNothing({ target: accountingDocumentFingerprints.sha256 }).returning({ id: accountingDocumentFingerprints.id });
        if (!fingerprint) {
          await bucket.delete(storageKey);
          stored = false;
          skippedContentDuplicates += 1;
          continue;
        }
        fingerprintId = fingerprint.id;
        await db.insert(dropboxDocumentInbox).values({
          dropboxFileId: source.id,
          sourcePath: source.path_display ?? source.path_lower ?? source.name,
          filename: source.name,
          storageKey,
          contentType: type,
          sizeBytes: bytes.byteLength,
          contentHash,
          modifiedAt: source.client_modified ?? null,
          receiptDate: extraction.receiptDate,
          vendor: extraction.vendor,
          grossAmountCents: extraction.grossAmountCents,
          currency: extraction.currency,
          extractionStatus: extraction.status,
          company: suggestion.company,
          assignmentStatus: suggestion.status,
          assignmentReason: suggestion.reason,
          createdAt: new Date().toISOString(),
        });
        imported += 1;
      } catch (error) {
        if (stored) await bucket.delete(storageKey).catch(() => undefined);
        if (fingerprintId) await db.delete(accountingDocumentFingerprints).where(eq(accountingDocumentFingerprints.id, fingerprintId)).catch(() => undefined);
        errors.push(error instanceof Error ? error.message : `„${source.name}“ konnte nicht vorgemerkt werden.`);
      }
    }
    const now = new Date().toISOString();
    await db.update(integrationConnections).set({ lastSyncedAt: now, lastError: errors[0] ?? null, updatedAt: now }).where(eq(integrationConnections.id, connection.id));
    return Response.json({
      imported,
      skippedDuplicates: listing.files.length - candidates.length,
      skippedContentDuplicates,
      remaining: Math.max(0, candidates.length - batch.length),
      unsupportedOrOversized: listing.ignored,
      truncated: listing.truncated,
      errors: errors.slice(0, 5),
      summary: `${imported} neue${imported === 1 ? "s" : ""} Dokument${imported === 1 ? "" : "e"} wurden als prüfbare Vorschau übernommen. Keine Monatsausgabe wurde automatisch gebucht.`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dropbox konnte nicht kontrolliert eingelesen werden.";
    await db.update(integrationConnections).set({ lastError: message, updatedAt: new Date().toISOString() }).where(eq(integrationConnections.id, connection.id));
    return Response.json({ error: message }, { status: 502 });
  }
}
