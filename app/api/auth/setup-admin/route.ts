import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "../../../../db";
import { setupTokens, users } from "../../../../db/schema";
import { hashPassword, hashToken } from "../../../../db/security";

export async function POST(request: Request) {
  try {
    const payload = await request.json() as { token?: string; password?: string };
    const token = payload.token?.trim() ?? "";
    const password = payload.password ?? "";
    if (token.length < 32 || password.length < 12) return Response.json({ error: "Der Link ist ungültig oder das Passwort ist zu kurz (mindestens 12 Zeichen)." }, { status: 400 });
    const db = getDb();
    const now = new Date().toISOString();
    const [setup] = await db.select().from(setupTokens).where(and(eq(setupTokens.tokenHash, await hashToken(token)), gt(setupTokens.expiresAt, now), isNull(setupTokens.usedAt))).limit(1);
    if (!setup) return Response.json({ error: "Dieser Einrichtungslink ist abgelaufen oder wurde bereits benutzt." }, { status: 401 });

    const passwordHash = await hashPassword(password);
    await db.update(users).set({ passwordHash, active: true, mustChangePassword: false }).where(eq(users.username, setup.username));
    await db.update(setupTokens).set({ usedAt: now }).where(eq(setupTokens.id, setup.id));
    return Response.json({ ok: true, username: setup.username });
  } catch (error) {
    console.error("RG Group admin setup failed", error);
    return Response.json({ error: "Die Einrichtung konnte gerade nicht abgeschlossen werden. Bitte versuche es noch einmal." }, { status: 500 });
  }
}
