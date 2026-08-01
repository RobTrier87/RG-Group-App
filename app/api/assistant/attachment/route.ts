import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { assistantMessages } from "../../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const messageId = Number(new URL(request.url).searchParams.get("messageId"));
  if (!Number.isInteger(messageId) || messageId < 1) return Response.json({ error: "Datei fehlt." }, { status: 400 });

  const [message] = await getDb().select().from(assistantMessages)
    .where(and(eq(assistantMessages.id, messageId), eq(assistantMessages.ownerId, user.id))).limit(1);
  if (!message?.attachmentKey || !message.attachmentType || !message.attachmentName) return Response.json({ error: "Die Datei wurde nicht gefunden." }, { status: 404 });

  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der sichere Datei-Speicher ist gerade nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(message.attachmentKey);
  if (!object) return Response.json({ error: "Die Datei wurde nicht gefunden." }, { status: 404 });

  return new Response(object.body, {
    headers: {
      "Content-Type": message.attachmentType,
      "Content-Length": String(object.size),
      "Cache-Control": "private, max-age=300",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(message.attachmentName)}`,
    },
  });
}
