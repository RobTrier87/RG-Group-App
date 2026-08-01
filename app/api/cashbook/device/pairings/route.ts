import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { createPairingCode } from "../../../../../db/cashbook-bot";
import { getDb } from "../../../../../db";
import { hashToken } from "../../../../../db/security";
import { cashbookBotDevices, cashbookBotPairings } from "../../../../../db/schema";

type RuntimeEnv = typeof env & { DB?: D1Database };

async function requireAdmin(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return { response: Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 }) };
  if (user.role !== "admin") return { response: Response.json({ error: "Nur Administratoren dürfen Buchungsgeräte koppeln." }, { status: 403 }) };
  return { user };
}

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;
  const db = getDb();
  const [pairings, devices] = await Promise.all([
    db.select({ id: cashbookBotPairings.id, status: cashbookBotPairings.status, createdAt: cashbookBotPairings.createdAt, expiresAt: cashbookBotPairings.expiresAt, claimedAt: cashbookBotPairings.claimedAt })
      .from(cashbookBotPairings).orderBy(desc(cashbookBotPairings.createdAt)).limit(10),
    db.select({ id: cashbookBotDevices.id, name: cashbookBotDevices.name, status: cashbookBotDevices.status, pairedAt: cashbookBotDevices.pairedAt, lastSeenAt: cashbookBotDevices.lastSeenAt, revokedAt: cashbookBotDevices.revokedAt })
      .from(cashbookBotDevices).orderBy(desc(cashbookBotDevices.pairedAt)).limit(20),
  ]);
  const now = new Date().toISOString();
  return Response.json({ pairings: pairings.map((row) => ({ ...row, status: row.status === "pending" && row.expiresAt <= now ? "expired" : row.status })), devices });
}

export async function POST(request: Request) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;
  const runtime = env as RuntimeEnv;
  if (!runtime.DB) return Response.json({ error: "Die Buchhaltungsdatenbank ist nicht verfügbar." }, { status: 503 });
  const payload = await request.json().catch(() => ({})) as { action?: unknown; deviceId?: unknown };
  const now = new Date();
  const createdAt = now.toISOString();

  if (payload.action === "create_pairing") {
    const pairingCode = createPairingCode();
    const id = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
    await runtime.DB.batch([
      runtime.DB.prepare("UPDATE cashbook_bot_pairings SET status = 'expired' WHERE status = 'pending' AND created_by = ?").bind(auth.user.id),
      runtime.DB.prepare(`INSERT INTO cashbook_bot_pairings
        (id, code_hash, status, created_by, created_at, expires_at)
        VALUES (?, ?, 'pending', ?, ?, ?)`).bind(id, await hashToken(pairingCode), auth.user.id, createdAt, expiresAt),
    ]);
    return Response.json({ pairingId: id, pairingCode, expiresAt, oneTime: true }, { status: 201 });
  }

  if (payload.action === "revoke_device") {
    const deviceId = typeof payload.deviceId === "string" ? payload.deviceId : "";
    if (!deviceId) return Response.json({ error: "Geräte-ID fehlt." }, { status: 400 });
    const db = getDb();
    const [device] = await db.select().from(cashbookBotDevices).where(eq(cashbookBotDevices.id, deviceId)).limit(1);
    if (!device) return Response.json({ error: "Gerät nicht gefunden." }, { status: 404 });
    if (device.status !== "active") return Response.json({ ok: true, status: "revoked", alreadyRevoked: true });
    await runtime.DB.prepare("UPDATE cashbook_bot_devices SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'").bind(createdAt, deviceId).run();
    return Response.json({ ok: true, status: "revoked" });
  }

  return Response.json({ error: "Ungültige Geräteaktion." }, { status: 400 });
}
