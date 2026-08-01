import { getSessionUser } from "../../../../db/auth";

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  return Response.json({ user: { id: user.id, username: user.username, displayName: user.displayName, role: user.role, businessUnit: user.businessUnit, mustChangePassword: user.mustChangePassword } });
}
