import { eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { sessions, users } from "../../../../db/schema";
import { hashToken, newToken, verifyPassword } from "../../../../db/security";

export async function POST(request: Request) {
  const payload = await request.json() as { username?: string; password?: string; remember?: boolean };
  const username = payload.username?.trim().toLowerCase() ?? "";
  const password = payload.password ?? "";
  const remember = payload.remember !== false;
  if (!username || !password) return Response.json({ error: "Benutzername und Passwort fehlen." }, { status: 400 });

  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
  if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
    return Response.json({ error: "Benutzername oder Passwort ist nicht korrekt." }, { status: 401 });
  }

  const token = newToken();
  const maxAge = remember ? 1000 * 60 * 60 * 24 * 30 : 1000 * 60 * 60 * 12;
  const expires = new Date(Date.now() + maxAge).toISOString();
  await db.insert(sessions).values({ tokenHash: await hashToken(token), userId: user.id, expiresAt: expires, createdAt: new Date().toISOString() });
  const lifetime = remember ? "; Max-Age=2592000" : "";
  return Response.json({ user: { id: user.id, username: user.username, displayName: user.displayName, role: user.role, businessUnit: user.businessUnit, mustChangePassword: user.mustChangePassword } }, { headers: { "Set-Cookie": `rg_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/${lifetime}` } });
}
