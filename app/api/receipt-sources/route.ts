import { env } from "cloudflare:workers";
import { and, eq, gte, isNull, lt } from "drizzle-orm";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { receiptOriginalSources } from "../../../db/schema";

const maxSourceBytes = 25 * 1024 * 1024;
const hashPattern = /^[a-f0-9]{64}$/;
const supportedExtensions = new Set(["pdf", "jpg", "jpeg", "png", "heic", "heif", "webp"]);
const supportedTypes = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/heic", "image/heif", "image/webp"]);

function decodeHeader(value: string | null, fallback: string) {
  if (!value) return fallback;
  try { return decodeURIComponent(value).trim().slice(0, 220) || fallback; } catch { return fallback; }
}

function safeFilename(name: string) {
  const cleaned = name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
  return cleaned || "quelle";
}

async function sha256(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const originalFilename = decodeHeader(request.headers.get("x-receipt-original-filename"), "quelle");
  const sourceFilename = decodeHeader(request.headers.get("x-receipt-source-label"), originalFilename);
  const extension = originalFilename.split(".").pop()?.toLowerCase() ?? "";
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "application/octet-stream";
  const position = Number(request.headers.get("x-receipt-source-position"));
  const declaredHash = request.headers.get("x-receipt-source-sha256")?.toLowerCase() ?? "";
  if (!supportedExtensions.has(extension) || !supportedTypes.has(contentType)) return Response.json({ error: "Die Originalquelle hat keinen erlaubten Dokumenttyp." }, { status: 400 });
  if (!Number.isInteger(position) || position < 0 || position >= 25) return Response.json({ error: "Die Reihenfolge der Originalquelle ist ungültig." }, { status: 400 });
  if (!hashPattern.test(declaredHash)) return Response.json({ error: "Die Prüfsumme der Originalquelle fehlt oder ist ungültig." }, { status: 400 });
  const bytes = await request.arrayBuffer().catch(() => null);
  if (!bytes?.byteLength || bytes.byteLength > maxSourceBytes) return Response.json({ error: "Die Originalquelle ist leer oder größer als 25 MB." }, { status: 400 });
  const contentSha256 = await sha256(bytes);
  if (contentSha256 !== declaredHash) return Response.json({ error: "Die Originalquelle hat sich während der Übertragung verändert." }, { status: 409 });

  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Originalspeicher ist gerade nicht verfügbar." }, { status: 503 });
  const db = getDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const [existing] = await db.select().from(receiptOriginalSources).where(and(
    eq(receiptOriginalSources.uploadedBy, user.id),
    eq(receiptOriginalSources.status, "staged"),
    eq(receiptOriginalSources.contentSha256, contentSha256),
    eq(receiptOriginalSources.sourceFilename, sourceFilename),
    eq(receiptOriginalSources.position, position),
    isNull(receiptOriginalSources.receiptUploadId),
    isNull(receiptOriginalSources.accountCardDocumentId),
    gte(receiptOriginalSources.expiresAt, nowIso),
  )).limit(1);
  if (existing && await bucket.get(existing.storageKey)) return Response.json({ sourceId: existing.id, reused: true });

  const expired = await db.select().from(receiptOriginalSources).where(and(
    eq(receiptOriginalSources.uploadedBy, user.id),
    eq(receiptOriginalSources.status, "staged"),
    isNull(receiptOriginalSources.receiptUploadId),
    isNull(receiptOriginalSources.accountCardDocumentId),
    lt(receiptOriginalSources.expiresAt, nowIso),
  )).limit(10);
  for (const source of expired) {
    await bucket.delete(source.storageKey).catch(() => undefined);
    await db.delete(receiptOriginalSources).where(eq(receiptOriginalSources.id, source.id)).catch(() => undefined);
  }

  const id = crypto.randomUUID();
  const storageKey = `buchhaltung/originalquellen/staging/${user.id}/${id}-${safeFilename(originalFilename)}`;
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();
  let stored = false;
  try {
    await bucket.put(storageKey, bytes, {
      httpMetadata: { contentType },
      customMetadata: { sourceFilename, originalFilename, contentSha256, uploadedBy: String(user.id), status: "staged" },
    });
    stored = true;
    await db.insert(receiptOriginalSources).values({
      id,
      receiptUploadId: null,
      accountCardDocumentId: null,
      storageKey,
      sourceFilename,
      originalFilename,
      contentType,
      sizeBytes: bytes.byteLength,
      contentSha256,
      position,
      uploadedBy: user.id,
      sourceProvider: "direct_upload",
      status: "staged",
      expiresAt,
      attachedAt: null,
      createdAt: nowIso,
    });
    return Response.json({ sourceId: id }, { status: 201 });
  } catch {
    if (stored) await bucket.delete(storageKey).catch(() => undefined);
    return Response.json({ error: "Die Originalquelle konnte nicht revisionssicher gespeichert werden." }, { status: 500 });
  }
}
