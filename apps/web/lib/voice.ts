import OpenAI from "openai";

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_SPEECH_CHARS = 4_000;
export const TRANSCRIBE_LANGUAGES = ["en", "ne"] as const;

const OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const OPENAI_SPEECH_MODEL = "gpt-4o-mini-tts";
const OPENAI_SPEECH_VOICE = "sage";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_TRANSCRIBE_MODEL = "gemini-flash-lite-latest";
const GEMINI_SPEECH_MODEL = "gemini-3.8-flash-tts";
// Charon: Gemini's calm, informative voice; it carries the lecturer tone.
const GEMINI_SPEECH_VOICE = "Charon";
const LANGUAGE_NAMES = { en: "English", ne: "Nepali" } as const;

export const PROFESSOR_VOICE_INSTRUCTIONS =
  "Speak as a warm, unhurried university professor at a whiteboard: clear diction, natural pauses between steps, gentle emphasis on key terms and formulas.";

export class VoiceNotConfiguredError extends Error {}

/** OpenAI when its key is set, otherwise Gemini; null when neither is configured. */
export function voiceProvider(): "openai" | "gemini" | null {
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.GEMINI_API_KEY) return "gemini";
  return null;
}

function openai() {
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 45_000, maxRetries: 1 });
}

async function gemini(model: string, body: object): Promise<{ text?: string; inlineData?: { mimeType: string; data: string } }> {
  // Gemini TTS occasionally answers with no candidates; one retry covers it.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(`${GEMINI_BASE}/${model}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY!,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(`Gemini returned ${response.status}`);
    const payload = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType: string; data: string } }[] } }[];
    };
    const part = payload.candidates?.[0]?.content?.parts?.[0];
    if (part) return part;
  }
  throw new Error("Gemini returned no content");
}

export async function transcribeAudio(audio: File, language?: (typeof TRANSCRIBE_LANGUAGES)[number]): Promise<string> {
  const provider = voiceProvider();
  if (!provider) throw new VoiceNotConfiguredError();

  if (provider === "openai") {
    const result = await openai().audio.transcriptions.create({
      file: audio,
      model: OPENAI_TRANSCRIBE_MODEL,
      ...(language ? { language } : {}),
    });
    return result.text.trim();
  }

  const part = await gemini(GEMINI_TRANSCRIBE_MODEL, {
    contents: [
      {
        parts: [
          {
            text: `Transcribe this student's spoken question exactly${language ? ` (it is in ${LANGUAGE_NAMES[language]})` : ""}. Reply with only the transcript. If there is no speech, reply with nothing.`,
          },
          {
            inlineData: {
              mimeType: audio.type.split(";")[0],
              data: Buffer.from(await audio.arrayBuffer()).toString("base64"),
            },
          },
        ],
      },
    ],
  });
  return (part.text ?? "").trim();
}

export async function synthesizeSpeech(text: string): Promise<{ body: BodyInit; contentType: string }> {
  const provider = voiceProvider();
  if (!provider) throw new VoiceNotConfiguredError();

  if (provider === "openai") {
    const speech = await openai().audio.speech.create({
      model: OPENAI_SPEECH_MODEL,
      voice: OPENAI_SPEECH_VOICE,
      input: text,
      instructions: PROFESSOR_VOICE_INSTRUCTIONS,
      response_format: "mp3",
    });
    return { body: speech.body as BodyInit, contentType: "audio/mpeg" };
  }

  const part = await gemini(GEMINI_SPEECH_MODEL, {
    // Text only: gemini-3.8-flash-tts reads any style prefix aloud and rejects
    // systemInstruction (checked live), so the tone comes from the chosen voice.
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: GEMINI_SPEECH_VOICE } } },
    },
  });
  if (!part.inlineData) throw new Error("Gemini returned no audio");
  // Current Gemini TTS returns a complete WAV file (checked: "RIFF" header).
  return {
    body: Buffer.from(part.inlineData.data, "base64"),
    contentType: part.inlineData.mimeType.startsWith("audio/wav") ? "audio/wav" : part.inlineData.mimeType,
  };
}

/** Accepts the container types MediaRecorder produces in current browsers. */
export function isSupportedAudio(type: string): boolean {
  const base = type.split(";")[0]!.trim().toLowerCase();
  return [
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "audio/x-wav",
  ].includes(base);
}
