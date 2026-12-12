import { getOrCreateCurrentUser } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/classroom/security";
import {
  isSupportedAudio,
  MAX_AUDIO_BYTES,
  TRANSCRIBE_LANGUAGES,
  transcribeAudio,
  voiceProvider,
} from "@/lib/voice";

export async function POST(req: Request) {
  // Each call spends the server's AI credit, so block cross-site posts.
  if (!isSameOriginRequest(req)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const form = await req.formData().catch(() => null);
  const audio = form?.get("audio");
  if (!(audio instanceof File) || audio.size === 0) {
    return Response.json({ error: "Attach a recording as 'audio'" }, { status: 400 });
  }
  if (audio.size > MAX_AUDIO_BYTES) {
    return Response.json({ error: "Recording is too long" }, { status: 413 });
  }
  if (!isSupportedAudio(audio.type)) {
    return Response.json({ error: "Unsupported audio format" }, { status: 415 });
  }
  const language = form?.get("language");
  const languageHint = TRANSCRIBE_LANGUAGES.find((code) => code === language);

  if (!voiceProvider()) {
    return Response.json({ error: "Voice is not configured" }, { status: 503 });
  }

  try {
    return Response.json({ text: await transcribeAudio(audio, languageHint) });
  } catch {
    return Response.json({ error: "Could not transcribe the recording" }, { status: 502 });
  }
}
