import { and, eq } from "drizzle-orm";
import { getDb } from "./index";
import { notifyNewAccountingTodo } from "./push";
import { accountingTodos, assistantActionLog, chatRooms, roomMessages, teamGoals } from "./schema";
import { ensureDefaultChatRooms } from "./chat";

export type AssistantAction =
  | { kind: "create_accounting_todo"; body: string; summary: string }
  | { kind: "complete_accounting_todo"; body: string; summary: string }
  | { kind: "delete_accounting_todo"; body: string; summary: string }
  | { kind: "create_team_goal"; company: "Restaurant" | "Apartments"; scope: "day" | "week" | "month"; target: string; note: string | null; summary: string }
  | { kind: "delete_team_goal"; company: "Restaurant" | "Apartments"; target: string; summary: string }
  | { kind: "create_team_message"; company: "Restaurant" | "Apartments" | "Buchhaltung"; body: string; summary: string }
  | { kind: "delete_team_message"; company: "Restaurant" | "Apartments" | "Buchhaltung"; body: string; summary: string };

type ActionUser = { id: number; role: string };
type ActionResult = { ok: true; summary: string } | { ok: false; error: string };

const companyValues = ["Restaurant", "Apartments", "Buchhaltung"] as const;
const goalCompanies = ["Restaurant", "Apartments"] as const;
const scopes = ["day", "week", "month"] as const;

const text = (value: unknown, limit = 500) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const isCompany = (value: string): value is (typeof companyValues)[number] => companyValues.includes(value as (typeof companyValues)[number]);
const isGoalCompany = (value: string): value is (typeof goalCompanies)[number] => goalCompanies.includes(value as (typeof goalCompanies)[number]);
const isScope = (value: string): value is (typeof scopes)[number] => scopes.includes(value as (typeof scopes)[number]);
const exact = (value: string) => value.trim().toLocaleLowerCase("de-DE").replace(/\s+/g, " ");

export function normalizeAssistantAction(value: unknown): AssistantAction | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const kind = text(input.kind, 80);
  const summary = text(input.summary, 220);
  const body = text(input.body, 1200);
  const target = text(input.target, 500);
  const company = text(input.company, 40);
  const scope = text(input.scope, 40);
  const note = text(input.note, 500) || null;

  if (kind === "create_accounting_todo" && body) return { kind, body, summary: summary || `Buchhaltungs-To-do anlegen: ${body}` };
  if (kind === "complete_accounting_todo" && body) return { kind, body, summary: summary || `Buchhaltungs-To-do abschließen: ${body}` };
  if (kind === "delete_accounting_todo" && body) return { kind, body, summary: summary || `Buchhaltungs-To-do löschen: ${body}` };
  if (kind === "create_team_goal" && isGoalCompany(company) && isScope(scope) && target) return { kind, company, scope, target, note, summary: summary || `Ziel für ${company} anlegen: ${target}` };
  if (kind === "delete_team_goal" && isGoalCompany(company) && target) return { kind, company, target, summary: summary || `Ziel für ${company} löschen: ${target}` };
  if (kind === "create_team_message" && isCompany(company) && body) return { kind, company, body, summary: summary || `Nachricht im ${company}-Firmenchat senden` };
  if (kind === "delete_team_message" && isCompany(company) && body) return { kind, company, body, summary: summary || `Nachricht im ${company}-Firmenchat löschen` };
  return null;
}

async function logAction(userId: number, action: AssistantAction) {
  await getDb().insert(assistantActionLog).values({
    userId,
    action: action.kind,
    summary: action.summary,
    payload: JSON.stringify(action),
    createdAt: new Date().toISOString(),
  });
}

async function resolveOpenTodo(body: string) {
  const rows = await getDb().select().from(accountingTodos).where(eq(accountingTodos.status, "open"));
  const matches = rows.filter((todo) => exact(todo.body) === exact(body));
  return matches.length === 1 ? matches[0] : null;
}

async function resolveActiveGoal(company: "Restaurant" | "Apartments", target: string) {
  const rows = await getDb().select().from(teamGoals).where(and(eq(teamGoals.company, company), eq(teamGoals.active, true)));
  const matches = rows.filter((goal) => exact(goal.target) === exact(target));
  return matches.length === 1 ? matches[0] : null;
}

async function groupRoom(company: "Restaurant" | "Apartments" | "Buchhaltung") {
  await ensureDefaultChatRooms();
  const [room] = await getDb().select().from(chatRooms).where(and(eq(chatRooms.company, company), eq(chatRooms.kind, "group"))).limit(1);
  return room ?? null;
}

export async function executeAssistantAction(user: ActionUser, actionInput: unknown): Promise<ActionResult> {
  if (user.role !== "admin") return { ok: false, error: "Nur Chef kann Assistenten-Aktionen in der gesamten App bestätigen." };
  const action = normalizeAssistantAction(actionInput);
  if (!action) return { ok: false, error: "Diese Aktion ist unvollständig oder nicht erlaubt." };
  const db = getDb();

  if (action.kind === "create_accounting_todo") {
    const [todo] = await db.insert(accountingTodos).values({ body: action.body, createdBy: user.id, createdAt: new Date().toISOString() }).returning();
    try {
      await notifyNewAccountingTodo(todo);
    } catch (error) {
      console.error("Push-Versand für Assistenten-Aufgabe fehlgeschlagen", error);
    }
  } else if (action.kind === "complete_accounting_todo") {
    const todo = await resolveOpenTodo(action.body);
    if (!todo) return { ok: false, error: "Das offene Buchhaltungs-To-do ist nicht eindeutig gefunden worden. Bitte nenne den genauen Text." };
    await db.update(accountingTodos).set({ status: "completed", completedBy: user.id, completedAt: new Date().toISOString() }).where(eq(accountingTodos.id, todo.id));
  } else if (action.kind === "delete_accounting_todo") {
    const todo = await resolveOpenTodo(action.body);
    if (!todo) return { ok: false, error: "Das offene Buchhaltungs-To-do ist nicht eindeutig gefunden worden. Bitte nenne den genauen Text." };
    await db.delete(accountingTodos).where(eq(accountingTodos.id, todo.id));
  } else if (action.kind === "create_team_goal") {
    await db.insert(teamGoals).values({ company: action.company, scope: action.scope, target: action.target, note: action.note, createdBy: user.id, createdAt: new Date().toISOString() });
  } else if (action.kind === "delete_team_goal") {
    const goal = await resolveActiveGoal(action.company, action.target);
    if (!goal) return { ok: false, error: "Das laufende Ziel ist nicht eindeutig gefunden worden. Bitte nenne den genauen Zieltext." };
    await db.update(teamGoals).set({ active: false }).where(eq(teamGoals.id, goal.id));
  } else if (action.kind === "create_team_message") {
    const room = await groupRoom(action.company);
    if (!room) return { ok: false, error: "Der Firmenchat konnte nicht gefunden werden." };
    await db.insert(roomMessages).values({ roomId: room.id, authorId: user.id, body: action.body, createdAt: new Date().toISOString() });
  } else if (action.kind === "delete_team_message") {
    const room = await groupRoom(action.company);
    if (!room) return { ok: false, error: "Der Firmenchat konnte nicht gefunden werden." };
    const rows = await db.select().from(roomMessages).where(and(eq(roomMessages.roomId, room.id), eq(roomMessages.body, action.body)));
    if (rows.length !== 1) return { ok: false, error: "Die Nachricht ist nicht eindeutig gefunden worden. Bitte nenne ihren vollständigen Text." };
    await db.delete(roomMessages).where(eq(roomMessages.id, rows[0].id));
  }

  await logAction(user.id, action);
  return { ok: true, summary: action.summary };
}
