import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { canAccessRoom } from "../../../../db/chat";
import { getDb } from "../../../../db";
import { roomMessages } from "../../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const messageId = Number(new URL(request.url).searchParams.get("messageId"));
  if (!Number.isInteger(messageId) || messageId < 1) return Response.json({ error: "Datei fehlt." }, { status: 400 });
  const db = getDb();
  const [message] = await db.select().from(roomMessages).where(eq(roomMessages.id, messageId)).limit(1);
  if (!message?.attachmentKey || !message.attachmentType || !message.attachmentName) return Response.json({ error: "Die Chat-Datei wurde nicht gefunden." }, { status: 404 });
  if (!(await canAccessRoom(user, message.roomId))) return Response.json({ error: "Für diese Chat-Datei hast du keinen Zugriff." }, { status: 403 });
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  if (!bucket) return Response.json({ error: "Der sichere Chat-Speicher ist gerade nicht verfügbar." }, { status: 503 });
  const object = await bucket.get(message.attachmentKey);
  if (!object) return Response.json({ error: "Die Chat-Datei wurde nicht gefunden." }, { status: 404 });
  return new Response(object.body, { headers: { "Content-Type": message.attachmentType, "Content-Length": String(object.size), "Cache-Control": "private, max-age=300", "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(message.attachmentName)}` } });
}
