import { z } from "zod";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { isSameOriginRequest } from "@/lib/classroom/security";
import {
  MAX_SPEECH_CHARS,
  PROFESSOR_VOICE_INSTRUCTIONS,
  SPEECH_MODEL,
  SPEECH_VOICE,
  voiceClient,
} from "@/lib/voice";

const schema = z.object({ text: z.string().trim().min(1).max(MAX_SPEECH_CHARS) });

export async function POST(req: Request) {
  // Each call spends the server's OpenAI credit, so block cross-site posts.
  if (!isSameOriginRequest(req)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Invalid speech request" }, { status: 400 });
  }

  const client = voiceClient();
  if (!client) {
    return Response.json({ error: "Voice is not configured" }, { status: 503 });
  }

  try {
    const speech = await client.audio.speech.create({
      model: SPEECH_MODEL,
      voice: SPEECH_VOICE,
      input: parsed.data.text,
      instructions: PROFESSOR_VOICE_INSTRUCTIONS,
      response_format: "mp3",
    });
    return new Response(speech.body, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ error: "Could not generate speech" }, { status: 502 });
  }
}
