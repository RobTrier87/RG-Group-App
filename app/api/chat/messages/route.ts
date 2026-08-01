import { env } from "cloudflare:workers";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { chatRoomMembers, roomMessages, roomReadStates, users } from "../../../../db/schema";
import { canAccessRoom } from "../../../../db/chat";
import { getSessionUser } from "../../../../db/auth";
import { sendChatPushNotifications } from "../../../../db/push";

const maxAttachmentSize = 25 * 1024 * 1024;

function safeFilename(name: string) {
  const cleaned = name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || "chat-datei";
}

function isAllowedAttachment(file: File) {
  return file.type.startsWith("image/") || file.type.startsWith("video/");
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const roomId = Number(new URL(request.url).searchParams.get("roomId"));
  if (!Number.isInteger(roomId) || roomId < 1) return Response.json({ error: "Chatraum fehlt." }, { status: 400 });
  if (!(await canAccessRoom(user, roomId))) return Response.json({ error: "Für diesen Chat hast du keinen Zugriff." }, { status: 403 });
  const db = getDb();
  const rows = await db.select({ id: roomMessages.id, body: roomMessages.body, createdAt: roomMessages.createdAt, author: users.displayName, authorId: roomMessages.authorId, attachmentKey: roomMessages.attachmentKey, attachmentName: roomMessages.attachmentName, attachmentType: roomMessages.attachmentType, attachmentSizeBytes: roomMessages.attachmentSizeBytes })
    .from(roomMessages).innerJoin(users, eq(roomMessages.authorId, users.id))
    .where(eq(roomMessages.roomId, roomId)).orderBy(asc(roomMessages.createdAt)).limit(200);
  const lastReadMessageId = rows.at(-1)?.id ?? 0;
  const lastReadAt = new Date().toISOString();
  await db.insert(roomReadStates).values({ roomId, userId: user.id, lastReadMessageId, lastReadAt }).onConflictDoUpdate({ target: [roomReadStates.roomId, roomReadStates.userId], set: { lastReadMessageId, lastReadAt } });
  const readStates = user.role === "admin"
    ? await db.select({ userId: roomReadStates.userId, lastReadMessageId: roomReadStates.lastReadMessageId, displayName: users.displayName })
      .from(roomReadStates).innerJoin(users, eq(roomReadStates.userId, users.id)).where(eq(roomReadStates.roomId, roomId))
    : [];
  const messages = rows.map(({ attachmentKey, attachmentName, attachmentType, attachmentSizeBytes, ...row }) => ({
    ...row,
    attachment: attachmentKey && attachmentName && attachmentType ? { name: attachmentName, type: attachmentType, sizeBytes: attachmentSizeBytes ?? 0 } : undefined,
    isOwn: row.authorId === user.id,
    seenBy: user.role === "admin" && row.authorId === user.id
      ? readStates.filter((state) => state.userId !== user.id && state.lastReadMessageId >= row.id).map((state) => state.displayName)
      : undefined,
  }));
  return Response.json({ messages });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const isFormRequest = request.headers.get("content-type")?.includes("multipart/form-data");
  let roomId = 0;
  let body = "";
  let attachment: File | null = null;
  if (isFormRequest) {
    const form = await request.formData();
    roomId = Number(form.get("roomId"));
    body = typeof form.get("body") === "string" ? String(form.get("body")).trim() : "";
    const file = form.get("attachment");
    attachment = file instanceof File ? file : null;
  } else {
    const payload = await request.json().catch(() => ({})) as { roomId?: number; body?: string };
    roomId = Number(payload.roomId);
    body = payload.body?.trim() ?? "";
  }
  if (!Number.isInteger(roomId) || roomId < 1 || (!body && !attachment)) return Response.json({ error: "Chatraum und Nachricht fehlen." }, { status: 400 });
  if (body.length > 2000) return Response.json({ error: "Die Nachricht ist zu lang." }, { status: 400 });
  if (attachment && (!attachment.size || attachment.size > maxAttachmentSize || !isAllowedAttachment(attachment))) return Response.json({ error: "Erlaubt sind Fotos und Videos bis 25 MB." }, { status: 400 });
  if (!(await canAccessRoom(user, roomId))) return Response.json({ error: "Für diesen Chat hast du keinen Zugriff." }, { status: 403 });
  const db = getDb();
  const now = new Date().toISOString();
  const bucket = (env as typeof env & { RECEIPTS?: R2Bucket }).RECEIPTS;
  let attachmentKey: string | null = null;
  if (attachment) {
    if (!bucket) return Response.json({ error: "Der sichere Chat-Speicher ist gerade nicht verfügbar." }, { status: 503 });
    const month = now.slice(0, 7);
    attachmentKey = `teamchat/${roomId}/${month}/${crypto.randomUUID()}-${safeFilename(attachment.name)}`;
    await bucket.put(attachmentKey, await attachment.arrayBuffer(), { httpMetadata: { contentType: attachment.type }, customMetadata: { originalFilename: attachment.name, roomId: String(roomId), uploadedBy: String(user.id) } });
  }
  try {
    const [message] = await db.insert(roomMessages).values({
      roomId,
      authorId: user.id,
      body,
      attachmentKey,
      attachmentName: attachment?.name ?? null,
      attachmentType: attachment?.type ?? null,
      attachmentSizeBytes: attachment?.size ?? null,
      createdAt: now,
    }).returning();
    const recipients = await db.select({ userId: chatRoomMembers.userId }).from(chatRoomMembers).where(eq(chatRoomMembers.roomId, roomId));
    try {
      await sendChatPushNotifications({ roomId, recipientIds: recipients.map((recipient) => recipient.userId).filter((userId) => userId !== user.id) });
    } catch (error) {
      console.error("Push-Versand nach Chat-Nachricht fehlgeschlagen", error);
    }
    return Response.json({ message }, { status: 201 });
  } catch {
    if (attachmentKey && bucket) await bucket.delete(attachmentKey);
    return Response.json({ error: "Die Nachricht konnte nicht vollständig gespeichert werden." }, { status: 500 });
  }
}
