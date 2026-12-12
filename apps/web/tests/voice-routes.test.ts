import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST as speak } from "../app/api/voice/speak/route";
import { POST as transcribe } from "../app/api/voice/transcribe/route";

const openai = vi.hoisted(() => ({
  transcribe: vi.fn(),
  speak: vi.fn(),
}));

vi.mock("openai", () => ({
  default: class {
    audio = {
      transcriptions: { create: openai.transcribe },
      speech: { create: openai.speak },
    };
  },
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/voice", () => import("../lib/voice"));
vi.mock("@/lib/classroom/security", () => import("../lib/classroom/security"));

const ORIGIN = { origin: "http://localhost" };

function audioForm(type = "audio/webm;codecs=opus", bytes = 16) {
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(bytes)], { type }), "question.webm");
  return form;
}

const transcribeRequest = (form: FormData, headers: Record<string, string> = ORIGIN) =>
  new Request("http://localhost/api/voice/transcribe", { method: "POST", body: form, headers });

const speakRequest = (body: unknown, headers: Record<string, string> = ORIGIN) =>
  new Request("http://localhost/api/voice/speak", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  vi.mocked(getOrCreateCurrentUser).mockResolvedValue({ id: "owner-1" } as never);
});

describe("voice routes", () => {
  it.each([
    ["transcribe", () => transcribe(transcribeRequest(audioForm(), { origin: "https://evil.example" }))],
    ["speak", () => speak(speakRequest({ text: "Hi" }, { origin: "https://evil.example" }))],
  ])("rejects cross-origin %s before authenticating", async (_label, call) => {
    expect((await call()).status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
  });

  it.each([
    ["transcribe", () => transcribe(transcribeRequest(audioForm()))],
    ["speak", () => speak(speakRequest({ text: "Hi" }))],
  ])("rejects anonymous %s", async (_label, call) => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null);
    expect((await call()).status).toBe(401);
  });

  it("rejects unsupported audio without calling the provider", async () => {
    const response = await transcribe(transcribeRequest(audioForm("video/x-msvideo")));
    expect(response.status).toBe(415);
    expect(openai.transcribe).not.toHaveBeenCalled();
  });

  it("transcribes a browser recording", async () => {
    openai.transcribe.mockResolvedValue({ text: "  What is a derivative?  " });
    const form = audioForm();
    form.append("language", "ne");

    const response = await transcribe(transcribeRequest(form));
    expect(await response.json()).toEqual({ text: "What is a derivative?" });
    expect(openai.transcribe).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-4o-mini-transcribe", language: "ne" }),
    );
  });

  it("returns spoken mp3 audio with professor instructions", async () => {
    openai.speak.mockResolvedValue(new Response("mp3-bytes"));

    const response = await speak(speakRequest({ text: "The slope is rise over run." }));
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(await response.text()).toBe("mp3-bytes");
    expect(openai.speak).toHaveBeenCalledWith(
      expect.objectContaining({
        input: "The slope is rise over run.",
        instructions: expect.stringContaining("professor"),
      }),
    );
  });

  it("rejects empty or oversized speech text", async () => {
    expect((await speak(speakRequest({ text: "" }))).status).toBe(400);
    expect((await speak(speakRequest({ text: "x".repeat(4_001) }))).status).toBe(400);
    expect(openai.speak).not.toHaveBeenCalled();
  });

  it("hides provider errors", async () => {
    openai.transcribe.mockRejectedValue(new Error("401 invalid key sk-test"));
    const response = await transcribe(transcribeRequest(audioForm()));
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("sk-test");
  });

  describe("with only a Gemini key", () => {
    beforeEach(() => {
      vi.stubEnv("OPENAI_API_KEY", "");
      vi.stubEnv("GEMINI_API_KEY", "gemini-test");
    });

    it("transcribes through Gemini with the key in a header, not the URL", async () => {
      const gemini = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ candidates: [{ content: { parts: [{ text: " What is slope? " }] } }] }),
      );

      const response = await transcribe(transcribeRequest(audioForm()));
      expect(await response.json()).toEqual({ text: "What is slope?" });
      const [url, init] = gemini.mock.calls[0]!;
      expect(String(url)).not.toContain("gemini-test");
      expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "gemini-test" });
      expect(openai.transcribe).not.toHaveBeenCalled();
      gemini.mockRestore();
    });

    it("returns Gemini WAV speech and retries an empty answer once", async () => {
      const wav = Buffer.from("RIFFfake").toString("base64");
      const gemini = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(
          Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: wav } }] } }] }),
        );

      const response = await speak(speakRequest({ text: "Rise over run." }));
      expect(response.headers.get("content-type")).toBe("audio/wav");
      expect(await response.text()).toBe("RIFFfake");
      expect(gemini).toHaveBeenCalledTimes(2);
      // Only the answer is sent; any instruction text would be read aloud.
      const body = JSON.parse((gemini.mock.calls[1]![1] as RequestInit).body as string);
      expect(body.contents).toEqual([{ parts: [{ text: "Rise over run." }] }]);
      gemini.mockRestore();
    });

    it("reports voice as not configured with no keys at all", async () => {
      vi.stubEnv("GEMINI_API_KEY", "");
      expect((await speak(speakRequest({ text: "Hi" }))).status).toBe(503);
    });
  });
});
