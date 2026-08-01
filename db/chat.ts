import { and, eq } from "drizzle-orm";
import { getDb } from "./index";
import { chatRoomMembers, chatRooms } from "./schema";

const defaultRooms = [
  { slug: "restaurant-firmenchat", company: "Restaurant" },
  { slug: "apartments-firmenchat", company: "Apartments" },
  { slug: "buchhaltung-firmenchat", company: "Buchhaltung" },
];

export async function ensureDefaultChatRooms() {
  const db = getDb();
  const now = new Date().toISOString();
  for (const room of defaultRooms) {
    await db.insert(chatRooms).values({ ...room, name: "Firmenchat", kind: "group", createdAt: now }).onConflictDoNothing();
  }
}

export async function canAccessRoom(user: { id: number; role: string }, roomId: number) {
  if (user.role === "admin") return true;
  const db = getDb();
  const [membership] = await db.select().from(chatRoomMembers).where(and(eq(chatRoomMembers.roomId, roomId), eq(chatRoomMembers.userId, user.id))).limit(1);
  return Boolean(membership);
}
