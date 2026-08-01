import { env } from "cloudflare:workers";
import { getDb } from "../../../../../db";
import { deriveTaskSigningKey, normalizePairingCode } from "../../../../../db/cashbook-bot";
import { hashToken, newToken } from "../../../../../db/security";
import { cashbookBotPairings } from "../../../../../db/schema";
import { eq } from "drizzle-orm";

type RuntimeEnv = typeof env & { DB?: D1Database; INTEGRATION_ENCRYPTION_KEY?: string };

export async function POST(request: Request) {
  const runtime = env as RuntimeEnv;
  if (!runtime.DB || !runtime.INTEGRATION_ENCRYPTION_KEY) return Response.json({ error: "Die sichere Geräte-Kopplung ist serverseitig nicht verfügbar." }, { status: 503 });
  const payload = await request.json().catch(() => ({})) as { pairing_code?: unknown; device_name?: unknown };
  const pairingCode = normalizePairingCode(payload.pairing_code);
  const deviceName = typeof payload.device_name === "string" ? payload.device_name.trim().slice(0, 80) : "";
  if (pairingCode.length !== 8 || deviceName.length < 2) return Response.json({ error: "Pairing-Code oder Gerätename ist ungültig." }, { status: 400 });

  const db = getDb();
  const codeHash = await hashToken(pairingCode);
  const [pairing] = await db.select().from(cashbookBotPairings).where(eq(cashbookBotPairings.codeHash, codeHash)).limit(1);
  const now = new Date().toISOString();
  if (!pairing || pairing.status !== "pending" || pairing.expiresAt <= now) return Response.json({ error: "Der einmalige Pairing-Code ist ungültig oder abgelaufen." }, { status: 410 });

  const deviceId = crypto.randomUUID();
  const deviceToken = newToken();
  const tokenHash = await hashToken(deviceToken);
  try {
    const results = await runtime.DB.batch([
      runtime.DB.prepare(`INSERT INTO cashbook_bot_devices
        (id, pairing_id, name, token_hash, status, paired_by, paired_at, last_seen_at)
        SELECT ?, id, ?, ?, 'active', created_by, ?, ? FROM cashbook_bot_pairings
        WHERE id = ? AND status = 'pending' AND expires_at > ?`)
        .bind(deviceId, deviceName, tokenHash, now, now, pairing.id, now),
      runtime.DB.prepare(`UPDATE cashbook_bot_pairings SET status = 'claimed', claimed_at = ?
        WHERE id = ? AND status = 'pending'
          AND EXISTS (SELECT 1 FROM cashbook_bot_devices WHERE pairing_id = cashbook_bot_pairings.id AND id = ?)`)
        .bind(now, pairing.id, deviceId),
    ]);
    if (!results[0].meta.changes || !results[1].meta.changes) return Response.json({ error: "Der Pairing-Code wurde bereits verwendet." }, { status: 409 });
  } catch {
    return Response.json({ error: "Die Geräte-Kopplung konnte nicht sicher abgeschlossen werden." }, { status: 409 });
  }

  return Response.json({
    device_id: deviceId,
    device_token: deviceToken,
    task_signing_key: await deriveTaskSigningKey(runtime.INTEGRATION_ENCRYPTION_KEY, deviceId),
    tasks_url: `${new URL(request.url).origin}/api/cashbook/device/tasks`,
  }, { status: 201 });
}
