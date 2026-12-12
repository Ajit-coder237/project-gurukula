import OpenAI from "openai";

export const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
export const SPEECH_MODEL = "gpt-4o-mini-tts";
export const SPEECH_VOICE = "sage";
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_SPEECH_CHARS = 4_000;
export const TRANSCRIBE_LANGUAGES = ["en", "ne"] as const;

export const PROFESSOR_VOICE_INSTRUCTIONS =
  "Speak as a warm, unhurried university professor at a whiteboard: clear diction, natural pauses between steps, gentle emphasis on key terms and formulas.";

export function voiceClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_API_KEY;
  return apiKey ? new OpenAI({ apiKey, timeout: 45_000, maxRetries: 1 }) : null;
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
