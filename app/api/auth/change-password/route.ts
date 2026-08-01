import { eq } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { users } from "../../../../db/schema";
import { hashPassword, verifyPassword } from "../../../../db/security";

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json() as { currentPassword?: string; newPassword?: string };
  const next = payload.newPassword ?? "";
  if (next.length < 10) return Response.json({ error: "Das neue Passwort muss mindestens 10 Zeichen haben." }, { status: 400 });
  if (!(await verifyPassword(payload.currentPassword ?? "", user.passwordHash))) return Response.json({ error: "Das bisherige Passwort stimmt nicht." }, { status: 401 });
  await getDb().update(users).set({ passwordHash: await hashPassword(next), mustChangePassword: false }).where(eq(users.id, user.id));
  return Response.json({ ok: true });
}
