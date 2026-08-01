import { env } from "cloudflare:workers";
import { getSessionUser } from "../../../../db/auth";

type TranscriptionResponse = { text?: string; error?: { message?: string } };

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "Bitte zuerst anmelden." }, { status: 401 });
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return Response.json({ error: "Die Sprachverbindung ist noch nicht eingerichtet." }, { status: 503 });

  const form = await request.formData().catch(() => null);
  const audio = form?.get("audio");
  if (!(audio instanceof File)) return Response.json({ error: "Die Audioaufnahme fehlt." }, { status: 400 });
  if (!audio.size) return Response.json({ error: "Die Audioaufnahme ist leer." }, { status: 400 });
  if (audio.size > 15 * 1024 * 1024) return Response.json({ error: "Die Audioaufnahme ist zu groß." }, { status: 413 });

  const upstream = new FormData();
  upstream.append("file", audio, audio.name || "aufnahme.webm");
  upstream.append("model", "gpt-4o-mini-transcribe");
  upstream.append("language", "de");
  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: upstream,
  });
  const result = await response.json().catch(() => ({})) as TranscriptionResponse;
  if (!response.ok || !result.text?.trim()) {
    console.error("OpenAI transcription error", response.status, result.error?.message);
    return Response.json({ error: "Die Aufnahme konnte nicht verstanden werden. Bitte versuche es noch einmal." }, { status: 502 });
  }
  return Response.json({ text: result.text.trim() });
}
