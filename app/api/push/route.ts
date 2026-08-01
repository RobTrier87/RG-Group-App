import { and, desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { pushPublicKey } from "../../../db/push";
import { pushSubscriptions } from "../../../db/schema";

type SubscriptionPayload = { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };

function preferences(record: typeof pushSubscriptions.$inferSelect | undefined) {
  return {
    subscribed: Boolean(record?.enabled),
    chatEnabled: record?.chatEnabled ?? true,
    taskEnabled: record?.taskEnabled ?? true,
    sound: record?.sound ?? true,
    vibration: record?.vibration ?? true,
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const db = getDb();
  const [subscription] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id)).orderBy(desc(pushSubscriptions.updatedAt)).limit(1);
  const publicKey = pushPublicKey();
  return Response.json({ configured: Boolean(publicKey), publicKey: publicKey || undefined, ...preferences(subscription) });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json().catch(() => ({})) as {
    action?: unknown;
    subscription?: SubscriptionPayload;
    endpoint?: unknown;
    chatEnabled?: unknown;
    taskEnabled?: unknown;
    sound?: unknown;
    vibration?: unknown;
  };
  const action = typeof payload.action === "string" ? payload.action : "";
  const db = getDb();

  if (action === "subscribe") {
    const endpoint = typeof payload.subscription?.endpoint === "string" ? payload.subscription.endpoint.trim() : "";
    const p256dh = typeof payload.subscription?.keys?.p256dh === "string" ? payload.subscription.keys.p256dh : "";
    const auth = typeof payload.subscription?.keys?.auth === "string" ? payload.subscription.keys.auth : "";
    if (!endpoint.startsWith("https://") || !p256dh || !auth) return Response.json({ error: "Die Benachrichtigungsfreigabe ist unvollständig." }, { status: 400 });
    if (!pushPublicKey()) return Response.json({ error: "Der sichere Benachrichtigungsdienst wird noch eingerichtet." }, { status: 503 });
    const now = new Date().toISOString();
    await db.insert(pushSubscriptions).values({
      userId: user.id,
      endpoint,
      p256dh,
      auth,
      enabled: true,
      chatEnabled: true,
      taskEnabled: true,
      sound: true,
      vibration: true,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: user.id, p256dh, auth, enabled: true, updatedAt: now },
    });
    return Response.json({ ok: true, subscribed: true, chatEnabled: true, taskEnabled: true, sound: true, vibration: true });
  }

  const endpoint = typeof payload.endpoint === "string" ? payload.endpoint.trim() : "";
  if (!endpoint) return Response.json({ error: "Das aktuelle Gerät wurde nicht erkannt." }, { status: 400 });
  const [existing] = await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.endpoint, endpoint))).limit(1);
  if (!existing) return Response.json({ error: "Bitte Benachrichtigungen auf diesem Gerät zuerst aktivieren." }, { status: 404 });

  if (action === "preferences") {
    const chatEnabled = typeof payload.chatEnabled === "boolean" ? payload.chatEnabled : existing.chatEnabled;
    const taskEnabled = typeof payload.taskEnabled === "boolean" ? payload.taskEnabled : existing.taskEnabled;
    const sound = typeof payload.sound === "boolean" ? payload.sound : existing.sound;
    const vibration = typeof payload.vibration === "boolean" ? payload.vibration : existing.vibration;
    const now = new Date().toISOString();
    await db.update(pushSubscriptions).set({ chatEnabled, taskEnabled, sound, vibration, enabled: true, updatedAt: now }).where(eq(pushSubscriptions.id, existing.id));
    return Response.json({ ok: true, subscribed: true, chatEnabled, taskEnabled, sound, vibration });
  }

  if (action === "unsubscribe") {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, existing.id));
    return Response.json({ ok: true, subscribed: false });
  }

  return Response.json({ error: "Unbekannte Benachrichtigungs-Aktion." }, { status: 400 });
}
