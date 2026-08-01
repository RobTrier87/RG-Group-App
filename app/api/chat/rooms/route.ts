import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { chatRoomMembers, chatRooms, roomMessages, roomReadStates, users } from "../../../../db/schema";
import { ensureDefaultChatRooms } from "../../../../db/chat";
import { getSessionUser } from "../../../../db/auth";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  await ensureDefaultChatRooms();
  const db = getDb();
  const baseRooms = user.role === "admin"
    ? await db.select().from(chatRooms).orderBy(asc(chatRooms.kind), asc(chatRooms.name))
    : await db.select({ id: chatRooms.id, name: chatRooms.name, kind: chatRooms.kind, company: chatRooms.company, slug: chatRooms.slug, createdAt: chatRooms.createdAt, createdBy: chatRooms.createdBy })
      .from(chatRooms).innerJoin(chatRoomMembers, eq(chatRoomMembers.roomId, chatRooms.id))
      .where(eq(chatRoomMembers.userId, user.id)).orderBy(asc(chatRooms.kind), asc(chatRooms.name));
  const rooms = await Promise.all(baseRooms.map(async (room) => {
    let name = room.name;
    if (room.kind === "private") {
      const members = await db.select({ userId: chatRoomMembers.userId, displayName: users.displayName })
        .from(chatRoomMembers).innerJoin(users, eq(chatRoomMembers.userId, users.id)).where(eq(chatRoomMembers.roomId, room.id));
      name = members.find((member) => member.userId !== user.id)?.displayName ?? room.name;
    }
    const [[latest], [readState]] = await Promise.all([
      db.select({ id: roomMessages.id, authorId: roomMessages.authorId }).from(roomMessages).where(eq(roomMessages.roomId, room.id)).orderBy(desc(roomMessages.id)).limit(1),
      db.select({ lastReadMessageId: roomReadStates.lastReadMessageId }).from(roomReadStates).where(and(eq(roomReadStates.roomId, room.id), eq(roomReadStates.userId, user.id))).limit(1),
    ]);
    const unreadCount = latest && latest.authorId !== user.id && latest.id > (readState?.lastReadMessageId ?? 0) ? 1 : 0;
    return { ...room, name, unreadCount };
  }));
  const restrictedContacts = user.username === "kremena" ? ["Chef", "Carmen"] : undefined;
  return Response.json({ rooms, restrictedContacts });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json() as { targetUsername?: string };
  const targetUsername = payload.targetUsername?.trim().toLowerCase() ?? "";
  if (!targetUsername) return Response.json({ error: "Person fehlt." }, { status: 400 });
  if (user.username === "kremena" && !["chef", "carmen"].includes(targetUsername)) return Response.json({ error: "Kremena kann nur Chef oder Carmen direkt anschreiben." }, { status: 403 });
  const db = getDb();
  const [target] = await db.select().from(users).where(and(eq(users.username, targetUsername), eq(users.active, true))).limit(1);
  if (!target || target.id === user.id) return Response.json({ error: "Diese Person ist nicht verfügbar." }, { status: 404 });
  const [firstId, secondId] = [user.id, target.id].sort((a, b) => a - b);
  const slug = `privat-${firstId}-${secondId}`;
  const now = new Date().toISOString();
  await db.insert(chatRooms).values({ slug, name: target.displayName, kind: "private", createdBy: user.id, createdAt: now }).onConflictDoNothing();
  const [room] = await db.select().from(chatRooms).where(eq(chatRooms.slug, slug)).limit(1);
  if (!room) return Response.json({ error: "Privater Chat konnte nicht angelegt werden." }, { status: 500 });
  await db.insert(chatRoomMembers).values([{ roomId: room.id, userId: user.id, joinedAt: now }, { roomId: room.id, userId: target.id, joinedAt: now }]).onConflictDoNothing();
  return Response.json({ room }, { status: 201 });
}
