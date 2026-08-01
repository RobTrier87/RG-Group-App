import { and, eq, gt } from "drizzle-orm";
import { getDb } from "./index";
import { sessions, users } from "./schema";
import { hashToken } from "./security";

function readCookie(request: Request, name: string) {
  const item = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return item?.slice(name.length + 1) ?? null;
}

export async function getSessionUser(request: Request) {
  const token = readCookie(request, "rg_session");
  if (!token) return null;
  const db = getDb();
  const [session] = await db.select().from(sessions).where(and(eq(sessions.tokenHash, await hashToken(token)), gt(sessions.expiresAt, new Date().toISOString()))).limit(1);
  if (!session) return null;
  const [user] = await db.select().from(users).where(eq(users.id, session.userId)).limit(1);
  return user?.active ? user : null;
}
