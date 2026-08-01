import { and, asc, desc, eq, or } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { notifyNewAccountingTodo } from "../../../../db/push";
import { accountingTodos, users } from "../../../../db/schema";

const allowed = (role: string) => role === "admin" || role === "accounting";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!allowed(user.role)) return Response.json({ error: "Kein Zugriff auf Buchhaltungs-To-dos." }, { status: 403 });
  const db = getDb();
  const openRows = await db.select({
    id: accountingTodos.id,
    body: accountingTodos.body,
    createdAt: accountingTodos.createdAt,
    createdBy: users.displayName,
    assignedUserId: accountingTodos.assignedUserId,
    dueAt: accountingTodos.dueAt,
  })
    .from(accountingTodos).innerJoin(users, eq(accountingTodos.createdBy, users.id)).where(eq(accountingTodos.status, "open")).orderBy(asc(accountingTodos.createdAt));
  const completed = await db.select({ id: accountingTodos.id, body: accountingTodos.body, completedAt: accountingTodos.completedAt, completedBy: users.displayName })
    .from(accountingTodos).innerJoin(users, eq(accountingTodos.completedBy, users.id)).where(eq(accountingTodos.status, "completed")).orderBy(desc(accountingTodos.completedAt));
  const recipients = await db.select({ id: users.id, displayName: users.displayName, role: users.role }).from(users).where(and(
    eq(users.active, true),
    or(eq(users.role, "admin"), eq(users.role, "accounting")),
  )).orderBy(asc(users.displayName));
  const recipientNames = new Map(recipients.map((recipient) => [recipient.id, recipient.displayName]));
  const open = openRows.map((todo) => ({
    ...todo,
    assignedTo: todo.assignedUserId ? recipientNames.get(todo.assignedUserId) ?? "Nicht mehr aktiv" : "Buchhaltungsteam",
  }));
  return Response.json({ open, completed, recipients });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (!allowed(user.role)) return Response.json({ error: "Kein Zugriff auf Buchhaltungs-To-dos." }, { status: 403 });
  const payload = await request.json() as { action?: string; body?: string; id?: number; assignedUserId?: number | null; dueAt?: string | null };
  const db = getDb();
  if (payload.action === "create") {
    const body = payload.body?.trim() ?? "";
    if (!body) return Response.json({ error: "Bitte To-do eingeben." }, { status: 400 });
    const assignedUserId = payload.assignedUserId == null ? null : Number(payload.assignedUserId);
    if (assignedUserId !== null) {
      const [recipient] = await db.select({ id: users.id }).from(users).where(and(
        eq(users.id, assignedUserId),
        eq(users.active, true),
        or(eq(users.role, "admin"), eq(users.role, "accounting")),
      )).limit(1);
      if (!recipient) return Response.json({ error: "Die ausgewählte zuständige Person ist nicht verfügbar." }, { status: 400 });
    }
    const dueDate = payload.dueAt ? new Date(payload.dueAt) : null;
    if (dueDate && (!Number.isFinite(dueDate.getTime()) || dueDate.getTime() <= Date.now())) {
      return Response.json({ error: "Die Fälligkeit muss in der Zukunft liegen." }, { status: 400 });
    }
    const [todo] = await db.insert(accountingTodos).values({
      body,
      assignedUserId,
      dueAt: dueDate?.toISOString() ?? null,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    }).returning();
    try {
      await notifyNewAccountingTodo(todo);
    } catch (error) {
      console.error("Push-Versand für neue Buchhaltungsaufgabe fehlgeschlagen", error);
    }
    return Response.json({ todo }, { status: 201 });
  }
  if (payload.action === "complete" && Number.isInteger(payload.id)) {
    const [todo] = await db.select().from(accountingTodos).where(and(eq(accountingTodos.id, payload.id!), eq(accountingTodos.status, "open"))).limit(1);
    if (!todo) return Response.json({ error: "To-do nicht gefunden oder bereits erledigt." }, { status: 404 });
    const completedAt = new Date().toISOString();
    await db.update(accountingTodos).set({ status: "completed", completedBy: user.id, completedAt }).where(eq(accountingTodos.id, todo.id));
    return Response.json({ ok: true, completedAt });
  }
  return Response.json({ error: "Ungültige Aktion." }, { status: 400 });
}
