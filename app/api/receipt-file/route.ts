import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { receiptOriginalSources, receiptUploads } from "../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Administratoren dürfen Originalbelege öffnen oder herunterladen." }, { status: 403 });

  const url = new URL(request.url);
  const id = Number(url.searchParams.get("id"));
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Beleg fehlt." }, { status: 400 });
  const db = getDb();
  const [record] = await db.select().from(receiptUploads).where(eq(receiptUploads.id, id)).limit(1);
  if (!record) return Response.json({ error: "Der Beleg wurde nicht gefunden." }, { status: 404 });

  const sourceId = url.searchParams.get("sourceId");
  let storageKey = record.storageKey;
  let filename = record.filename;
  let contentType = record.contentType;
  let variant = "working-copy";
  if (sourceId) {
    const [source] = await db.select().from(receiptOriginalSources).where(and(eq(receiptOriginalSources.id, sourceId), eq(receiptOriginalSources.receiptUploadId, id), eq(receiptOriginalSources.status, "attached"))).limit(1);
    if (!source) return Response.json({ error: "Die revisionssichere Originalquelle wurde nicht gefunden." }, { status: 404 });
    storageKey = source.storageKey;
    filename = source.originalFilename;
    contentType = source.contentType;
    variant = "original-source";
  }

  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der geschützte Beleg-Speicher ist gerade nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(storageKey);
  if (!object) return Response.json({ error: variant === "working-copy" ? "Die PDF-Arbeitsfassung wurde nicht gefunden." : "Die Originalquelle wurde nicht gefunden." }, { status: 404 });

  return new Response(object.body, {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(object.size),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-RG-Document-Variant": variant,
      "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    },
  });
}
