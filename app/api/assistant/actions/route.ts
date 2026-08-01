import { getSessionUser } from "../../../../db/auth";
import { executeAssistantAction } from "../../../../db/assistant-actions";

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json().catch(() => ({})) as { action?: unknown };
  const result = await executeAssistantAction(user, payload.action);
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
