import { and, desc, eq } from "drizzle-orm";
import { getSessionUser } from "../../../../db/auth";
import { getDb } from "../../../../db";
import { assistantMessages } from "../../../../db/schema";

const scopes = new Set(["RG Group", "Restaurant", "Apartments", "Buchhaltung"]);
const authors = new Set(["chef", "assistant", "system"]);

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const scope = new URL(request.url).searchParams.get("scope") ?? "RG Group";
  if (!scopes.has(scope)) return Response.json({ error: "Unbekannter Assistenten-Bereich." }, { status: 400 });
  const rows = (await getDb().select({ id: assistantMessages.id, author: assistantMessages.author, body: assistantMessages.body, createdAt: assistantMessages.createdAt, attachmentKey: assistantMessages.attachmentKey, attachmentName: assistantMessages.attachmentName, attachmentType: assistantMessages.attachmentType, attachmentSizeBytes: assistantMessages.attachmentSizeBytes })
    .from(assistantMessages).where(and(eq(assistantMessages.ownerId, user.id), eq(assistantMessages.scope, scope))).orderBy(desc(assistantMessages.createdAt)).limit(300)).reverse();
  const messages = rows.map(({ attachmentKey, attachmentName, attachmentType, attachmentSizeBytes, ...message }) => ({
    ...message,
    attachment: attachmentKey && attachmentName && attachmentType ? { name: attachmentName, type: attachmentType, sizeBytes: attachmentSizeBytes ?? 0 } : undefined,
  }));
  return Response.json({ messages });
}

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json().catch(() => ({})) as { scope?: string; author?: string; body?: string };
  const scope = payload.scope?.trim() ?? "";
  const author = payload.author?.trim() ?? "";
  const body = payload.body?.trim() ?? "";
  if (!scopes.has(scope) || !authors.has(author) || !body || body.length > 4000) return Response.json({ error: "Die Gesprächsnachricht ist unvollständig." }, { status: 400 });
  const [message] = await getDb().insert(assistantMessages).values({ ownerId: user.id, scope, author, body, createdAt: new Date().toISOString() }).returning();
  return Response.json({ message }, { status: 201 });
}
