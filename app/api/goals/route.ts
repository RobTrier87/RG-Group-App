import { and, asc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../db/auth";
import { getDb } from "../../../db";
import { teamGoals, users } from "../../../db/schema";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const company = new URL(request.url).searchParams.get("company") ?? "Restaurant";
  const goals = await getDb().select({ id: teamGoals.id, scope: teamGoals.scope, target: teamGoals.target, note: teamGoals.note, createdAt: teamGoals.createdAt, createdBy: users.displayName })
    .from(teamGoals).innerJoin(users, eq(teamGoals.createdBy, users.id)).where(and(eq(teamGoals.company, company), eq(teamGoals.active, true))).orderBy(asc(teamGoals.createdAt));
  return Response.json({ goals });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Nur Chef kann Ziele anlegen." }, { status: 403 });
  const payload = await request.json() as { company?: string; scope?: string; target?: string; note?: string };
  const scope = payload.scope ?? "day";
  const target = payload.target?.trim() ?? "";
  if (!["day", "week", "month"].includes(scope) || !target) return Response.json({ error: "Ziel und Zeitraum fehlen." }, { status: 400 });
  const [goal] = await getDb().insert(teamGoals).values({ company: payload.company ?? "Restaurant", scope, target, note: payload.note?.trim() || null, createdBy: user.id, createdAt: new Date().toISOString() }).returning();
  return Response.json({ goal }, { status: 201 });
}
