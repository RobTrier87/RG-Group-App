import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { getDb } from "../../../../../db";
import { dropboxDocumentInbox } from "../../../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen die Dropbox-Vorschau öffnen." }, { status: 403 });
  const id = Number(new URL(request.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Dokument fehlt." }, { status: 400 });
  const [record] = await getDb().select().from(dropboxDocumentInbox).where(eq(dropboxDocumentInbox.id, id)).limit(1);
  if (!record) return Response.json({ error: "Dokument nicht gefunden." }, { status: 404 });
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Dokumentspeicher nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(record.storageKey);
  if (!object) return Response.json({ error: "Vorschaudatei nicht gefunden." }, { status: 404 });
  return new Response(object.body, {
    headers: {
      "Content-Type": record.contentType ?? "application/octet-stream",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(record.filename)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
