import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "../../../db";
import { getSessionUser } from "../../../db/auth";
import { reminders, users } from "../../../db/schema";

const allowed = (role: string) => role === "admin" || role === "accounting";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!allowed(user.role)) return Response.json({ error: "Kein Zugriff auf Erinnerungen." }, { status: 403 });
  const db = getDb();
  const recipients = await db.select({ id: users.id, displayName: users.displayName, role: users.role })
    .from(users).where(eq(users.active, true)).orderBy(asc(users.displayName));
  const recipientNames = new Map(recipients.map((recipient) => [recipient.id, recipient.displayName]));
  const openRows = await db.select().from(reminders).where(eq(reminders.status, "open")).orderBy(asc(reminders.dueAt));
  const completedRows = await db.select().from(reminders).where(eq(reminders.status, "completed")).orderBy(desc(reminders.completedAt));
  const decorate = (reminder: typeof reminders.$inferSelect) => ({
    ...reminder,
    recipientName: recipientNames.get(reminder.recipientUserId) ?? "Nicht mehr aktiv",
  });
  return Response.json({ open: openRows.map(decorate), completed: completedRows.map(decorate), recipients, currentUserId: user.id });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!allowed(user.role)) return Response.json({ error: "Kein Zugriff auf Erinnerungen." }, { status: 403 });
  const payload = await request.json().catch(() => ({})) as { action?: string; body?: string; recipientUserId?: number; dueAt?: string; id?: number };
  const db = getDb();

  if (payload.action === "create") {
    const body = payload.body?.trim() ?? "";
    const recipientUserId = Number(payload.recipientUserId);
    const dueDate = payload.dueAt ? new Date(payload.dueAt) : null;
    if (!body) return Response.json({ error: "Bitte Erinnerung eingeben." }, { status: 400 });
    if (!Number.isInteger(recipientUserId)) return Response.json({ error: "Bitte eine Person auswählen." }, { status: 400 });
    if (!dueDate || !Number.isFinite(dueDate.getTime()) || dueDate.getTime() <= Date.now()) {
      return Response.json({ error: "Die Erinnerungszeit muss in der Zukunft liegen." }, { status: 400 });
    }
    const [recipient] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, recipientUserId), eq(users.active, true))).limit(1);
    if (!recipient) return Response.json({ error: "Die ausgewählte Person ist nicht verfügbar." }, { status: 400 });
    const [reminder] = await db.insert(reminders).values({
      body,
      recipientUserId,
      dueAt: dueDate.toISOString(),
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    }).returning();
    return Response.json({ reminder }, { status: 201 });
  }

  if (payload.action === "complete" && Number.isInteger(payload.id)) {
    const [reminder] = await db.select().from(reminders).where(and(eq(reminders.id, payload.id!), eq(reminders.status, "open"))).limit(1);
    if (!reminder) return Response.json({ error: "Erinnerung nicht gefunden oder bereits erledigt." }, { status: 404 });
    if (user.role !== "admin" && reminder.recipientUserId !== user.id) {
      return Response.json({ error: "Nur die zuständige Person kann diese Erinnerung abschließen." }, { status: 403 });
    }
    const completedAt = new Date().toISOString();
    await db.update(reminders).set({ status: "completed", completedBy: user.id, completedAt }).where(eq(reminders.id, reminder.id));
    return Response.json({ ok: true, completedAt });
  }

  return Response.json({ error: "Ungültige Aktion." }, { status: 400 });
}
