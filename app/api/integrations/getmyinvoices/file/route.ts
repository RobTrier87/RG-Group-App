import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { getDb } from "../../../../../db";
import { getMyInvoicesAttachments, getMyInvoicesDocumentInbox } from "../../../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen GetMyInvoices-Originale öffnen." }, { status: 403 });
  const url = new URL(request.url);
  const id = Number(url.searchParams.get("id"));
  const attachmentId = Number(url.searchParams.get("attachmentId"));
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Dokument fehlt." }, { status: 400 });
  const db = getDb();
  let storageKey = "";
  let filename = "";
  let contentType = "application/octet-stream";
  if (Number.isInteger(attachmentId) && attachmentId > 0) {
    const [attachment] = await db.select().from(getMyInvoicesAttachments).where(eq(getMyInvoicesAttachments.id, attachmentId)).limit(1);
    if (!attachment || attachment.documentInboxId !== id) return Response.json({ error: "Anlage wurde nicht gefunden." }, { status: 404 });
    storageKey = attachment.storageKey;
    filename = attachment.filename;
    contentType = attachment.contentType ?? contentType;
  } else {
    const [record] = await db.select().from(getMyInvoicesDocumentInbox).where(eq(getMyInvoicesDocumentInbox.id, id)).limit(1);
    if (!record?.storageKey) return Response.json({ error: "Für dieses Dokument liegt keine separate Originaldatei vor." }, { status: 404 });
    storageKey = record.storageKey;
    filename = record.filename;
    contentType = record.contentType ?? contentType;
  }
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(storageKey);
  if (!object) return Response.json({ error: "Die Datei wurde im geschützten Speicher nicht gefunden." }, { status: 404 });
  return new Response(object.body, { headers: { "Content-Type": contentType, "Content-Length": String(object.size), "Cache-Control": "private, max-age=300", "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(filename)}` } });
}
