import { env } from "cloudflare:workers";
import { and, eq, gt } from "drizzle-orm";
import { getSessionUser } from "../../../../../db/auth";
import { getDb } from "../../../../../db";
import { integrationConnections, integrationOauthStates } from "../../../../../db/schema";
import { encryptIntegrationSecret } from "../../../../../db/integration-crypto";

type RuntimeEnv = typeof env & { INTEGRATION_ENCRYPTION_KEY?: string; DROPBOX_APP_KEY?: string; DROPBOX_APP_SECRET?: string };

export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user || user.role !== "admin") return Response.redirect(new URL("/login", request.url));
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (error || !state || !code) return Response.redirect(new URL("/?integration=dropbox&status=abgebrochen", request.url));
  const db = getDb();
  const [stateRecord] = await db.select().from(integrationOauthStates).where(and(eq(integrationOauthStates.provider, "dropbox"), eq(integrationOauthStates.state, state), eq(integrationOauthStates.userId, user.id), gt(integrationOauthStates.expiresAt, new Date().toISOString()))).limit(1);
  if (!stateRecord) return Response.redirect(new URL("/?integration=dropbox&status=ungueltig", request.url));
  const runtime = env as RuntimeEnv;
  if (!runtime.DROPBOX_APP_KEY || !runtime.DROPBOX_APP_SECRET) return Response.redirect(new URL("/?integration=dropbox&status=fehlt", request.url));

  const redirectUri = new URL("/api/integrations/dropbox/callback", request.url).toString();
  const form = new URLSearchParams({ code, grant_type: "authorization_code", client_id: runtime.DROPBOX_APP_KEY, client_secret: runtime.DROPBOX_APP_SECRET, redirect_uri: redirectUri });
  const response = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
  const token = await response.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; account_id?: string };
  if (!response.ok || !(token.refresh_token ?? token.access_token)) return Response.redirect(new URL("/?integration=dropbox&status=fehler", request.url));
  let encryptedSecret: string;
  try { encryptedSecret = await encryptIntegrationSecret(JSON.stringify(token), runtime.INTEGRATION_ENCRYPTION_KEY); }
  catch { return Response.redirect(new URL("/?integration=dropbox&status=speicher", request.url)); }
  const now = new Date().toISOString();
  await db.insert(integrationConnections).values({ provider: "dropbox", status: "connected", accountLabel: token.account_id ?? "Dropbox · Roh im Pott", scopes: "files.metadata.read,files.content.read", encryptedSecret, createdBy: user.id, updatedAt: now })
    .onConflictDoUpdate({ target: integrationConnections.provider, set: { status: "connected", accountLabel: token.account_id ?? "Dropbox · Roh im Pott", scopes: "files.metadata.read,files.content.read", encryptedSecret, lastError: null, updatedAt: now } });
  await db.delete(integrationOauthStates).where(eq(integrationOauthStates.id, stateRecord.id));
  return Response.redirect(new URL("/?integration=dropbox&status=verbunden", request.url));
}
