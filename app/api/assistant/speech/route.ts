import { env } from "cloudflare:workers";
import { getSessionUser } from "../../../../db/auth";

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const payload = await request.json().catch(() => ({})) as { text?: string };
  const text = payload.text?.trim() ?? "";
  if (!text) return Response.json({ error: "Der Antworttext fehlt." }, { status: 400 });
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return Response.json({ error: "Die Sprachverbindung ist noch nicht eingerichtet." }, { status: 503 });

  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "tts-1", voice: "alloy", input: text.slice(0, 4000), response_format: "mp3" }),
  });
  if (!response.ok) {
    console.error("OpenAI speech error", response.status);
    return Response.json({ error: "Die gesprochene Antwort konnte nicht erstellt werden." }, { status: 502 });
  }
  return new Response(await response.arrayBuffer(), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}
