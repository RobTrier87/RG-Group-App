import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { getDb } from "../../../../../db";
import { accountCardDocuments, receiptOriginalSources } from "../../../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Konto- und Kartenunterlagen öffnen." }, { status: 403 });
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const company = url.searchParams.get("company") ?? "";
  if (!id || !["Restaurant", "Apartments"].includes(company)) return Response.json({ error: "Dokument oder Firma fehlt." }, { status: 400 });
  const db = getDb();
  const [document] = await db.select().from(accountCardDocuments).where(and(eq(accountCardDocuments.id, id), eq(accountCardDocuments.company, company))).limit(1);
  if (!document) return Response.json({ error: "Die Unterlage wurde in diesem Unternehmen nicht gefunden." }, { status: 404 });
  let storageKey = document.storageKey;
  let filename = document.filename;
  let contentType = document.contentType;
  let variant = "working-copy";
  const sourceId = url.searchParams.get("sourceId");
  if (sourceId) {
    const [source] = await db.select().from(receiptOriginalSources).where(and(eq(receiptOriginalSources.id, sourceId), eq(receiptOriginalSources.accountCardDocumentId, id), eq(receiptOriginalSources.status, "attached"))).limit(1);
    if (!source) return Response.json({ error: "Die revisionssichere Originalquelle wurde nicht gefunden." }, { status: 404 });
    storageKey = source.storageKey;
    filename = source.originalFilename;
    contentType = source.contentType;
    variant = "original-source";
  }
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Dokumentenspeicher ist gerade nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(storageKey);
  if (!object) return Response.json({ error: "Die geschützte Dokumentdatei wurde nicht gefunden." }, { status: 404 });
  return new Response(object.body, { headers: {
    "Content-Type": contentType,
    "Content-Length": String(object.size),
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-RG-Document-Variant": variant,
    "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(filename)}`,
  } });
}
