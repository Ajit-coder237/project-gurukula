"use client";

import { Tldraw, type Editor } from "@tldraw/tldraw";
import type { SourceCitation } from "@tutoros/types";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AnimationJobView } from "@/lib/animation";
import {
  applyWhiteboardEvents,
  focusCurrentSection,
  type WhiteboardEventInput,
} from "@/lib/whiteboard/commands";
import { QuizPanel } from "@/components/QuizPanel";

export interface LessonConversationMessage {
  id: string;
  role: "STUDENT" | "TUTOR";
  content: string;
  citations: SourceCitation[];
  createdAt: string;
}

interface TutorApiResponse {
  answer?: string;
  checkForUnderstanding?: string;
  animationJob?: AnimationJobView;
  messages?: LessonConversationMessage[];
  whiteboardEvents?: WhiteboardEventInput[];
  error?: string;
}

interface WhiteboardHistoryResponse {
  events: WhiteboardEventInput[];
}

export function LessonClient({
  lessonId,
  courseId,
  topicId,
  topicTitle,
  initialMessages,
}: {
  lessonId: string;
  courseId: string;
  topicId: string | null;
  topicTitle: string;
  initialMessages: LessonConversationMessage[];
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState(initialMessages);
  const [busy, setBusy] = useState(false);
  const [boardReady, setBoardReady] = useState(false);
  const [boardStatus, setBoardStatus] = useState("Connecting to lesson board…");
  const [error, setError] = useState("");
  const [voiceOn, setVoiceOn] = useState(true);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [animation, setAnimation] = useState<AnimationJobView | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const flushRef = useRef<(() => void) | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);

  /** Stops the current spoken explanation and draws whatever it had not reached yet. */
  const stopSpeaking = useCallback(() => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current = [];
    audioRef.current?.pause();
    audioRef.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    flushRef.current?.();
  }, []);

  useEffect(() => () => {
    stopSpeaking();
    // Leaving the page discards an unsent recording instead of transcribing it.
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      recorder.stream.getTracks().forEach((track) => track.stop());
      recorder.stop();
    }
  }, [stopSpeaking]);

  /**
   * Presents a tutor turn like a lecturer: the answer is spoken while the
   * board actions appear one at a time, spread evenly across the narration.
   * Without voice (or if speech fails) the board is drawn immediately.
   */
  const presentTurn = useCallback(
    async (
      activeEditor: Editor,
      events: WhiteboardEventInput[],
      speech: string,
    ) => {
      stopSpeaking();
      let drawn = 0;
      let warnings = 0;
      const drawUpTo = (count: number) => {
        if (count <= drawn) return;
        const replay = applyWhiteboardEvents(
          activeEditor,
          events.slice(drawn, count),
        );
        warnings += replay.warnings.length;
        drawn = count;
        focusCurrentSection(activeEditor);
        setBoardStatus(
          events.length === 0
            ? "Tutor response received · no drawing required"
            : `Drew ${drawn - warnings} of ${events.length} board action(s)` +
                (warnings > 0 ? ` · ${warnings} skipped` : ""),
        );
      };

      if (!voiceOn || !speech) {
        drawUpTo(events.length);
        return;
      }

      let audioUrl: string;
      try {
        const response = await fetch("/api/voice/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: speech.slice(0, 4_000) }),
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(payload.error ?? "Voice is unavailable");
        }
        audioUrl = URL.createObjectURL(await response.blob());
      } catch (cause) {
        // Server voice can run out (Gemini's free tier allows 10 speech
        // requests a day); the browser's own voice is free and unlimited.
        if ("speechSynthesis" in window) {
          const utterance = new SpeechSynthesisUtterance(speech);
          utterance.rate = 0.95;
          const finish = () => {
            flushRef.current = null;
            drawUpTo(events.length);
            setSpeaking(false);
          };
          flushRef.current = finish;
          utterance.onend = finish;
          utterance.onerror = finish;
          // The browser gives no duration up front: pace drawing at ~150 words a minute.
          const estimatedMs = speech.split(/\s+/).length * 400;
          const gap = estimatedMs / (events.length + 1);
          timersRef.current = events.map((_, index) =>
            window.setTimeout(() => drawUpTo(index + 1), gap * (index + 1)),
          );
          setSpeaking(true);
          window.speechSynthesis.speak(utterance);
          return;
        }
        setError(
          `${cause instanceof Error ? cause.message : "Voice is unavailable"} · showing the board without narration`,
        );
        drawUpTo(events.length);
        return;
      }

      const audio = new Audio(audioUrl);
      audioRef.current = audio;
      const finish = () => {
        flushRef.current = null;
        drawUpTo(events.length);
        setSpeaking(false);
        URL.revokeObjectURL(audioUrl);
      };
      flushRef.current = finish;
      audio.onloadedmetadata = () => {
        const durationMs = Number.isFinite(audio.duration)
          ? audio.duration * 1_000
          : 0;
        const gap = durationMs / (events.length + 1);
        timersRef.current = events.map((_, index) =>
          window.setTimeout(() => drawUpTo(index + 1), gap * (index + 1)),
        );
      };
      audio.onended = finish;
      audio.onerror = finish;
      setSpeaking(true);
      // Autoplay can be refused (e.g. no prior click); fall back to drawing.
      await audio.play().catch(finish);
    },
    [stopSpeaking, voiceOn],
  );

  useEffect(() => {
    if (!editor) return;
    const activeEditor = editor;

    const controller = new AbortController();
    setBoardReady(false);
    async function restoreBoard() {
      try {
        setBoardStatus("Loading saved whiteboard…");
        const response = await fetch(
          `/api/whiteboard?lessonId=${encodeURIComponent(lessonId)}`,
          { signal: controller.signal },
        );
        const payload = (await response.json()) as WhiteboardHistoryResponse & {
          error?: string;
        };
        if (!response.ok)
          throw new Error(payload.error ?? "Unable to load lesson board");

        const replay = applyWhiteboardEvents(
          activeEditor,
          payload.events ?? [],
        );
        focusCurrentSection(activeEditor, false);
        setBoardReady(true);
        setBoardStatus(
          replay.warnings.length > 0
            ? `Board ready · ${replay.warnings.length} invalid event(s) skipped`
            : `Board ready · ${(payload.events ?? []).length} saved event(s)`,
        );
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") return;
        setBoardReady(true);
        setBoardStatus("Board history could not be loaded");
        setError(
          cause instanceof Error
            ? cause.message
            : "Unable to restore the board",
        );
      }
    }

    void restoreBoard();
    return () => controller.abort();
  }, [editor, lessonId]);

  const askTutor = useCallback(async (spokenQuestion?: string) => {
    const question = (spokenQuestion ?? message).trim();
    if (!question || busy || !editor || !boardReady) return;

    setBusy(true);
    setError("");
    stopSpeaking();
    try {
      const response = await fetch("/api/lesson/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lessonId,
          message: question,
          teachingMode: "socratic",
          explanationStyle: "intuitive",
        }),
      });
      const payload = (await response.json()) as TutorApiResponse;
      if (!response.ok)
        throw new Error(payload.error ?? "The tutor could not answer");

      if (payload.messages?.length) {
        setMessages((current) => [...current, ...payload.messages!].slice(-40));
      }
      setMessage("");

      if (payload.animationJob) setAnimation(payload.animationJob);
      setBusy(false);
      const speech = [payload.answer, payload.checkForUnderstanding]
        .filter(Boolean)
        .join("\n\n");
      await presentTurn(editor, payload.whiteboardEvents ?? [], speech);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }, [boardReady, busy, editor, lessonId, message, presentTurn, stopSpeaking]);

  const toggleRecording = useCallback(async () => {
    if (recorderRef.current) {
      recorderRef.current.stop();
      return;
    }
    setError("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone permission was not granted.");
      return;
    }
    stopSpeaking();
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const maxTimer = window.setTimeout(() => recorder.stop(), 60_000);
    recorder.ondataavailable = (event) => chunks.push(event.data);
    recorder.onstop = async () => {
      window.clearTimeout(maxTimer);
      stream.getTracks().forEach((track) => track.stop());
      recorderRef.current = null;
      setRecording(false);

      const type = recorder.mimeType || "audio/webm";
      const extension = type.includes("mp4") ? "mp4" : type.includes("ogg") ? "ogg" : "webm";
      const form = new FormData();
      form.append("audio", new Blob(chunks, { type }), `question.${extension}`);
      setTranscribing(true);
      try {
        const response = await fetch("/api/voice/transcribe", {
          method: "POST",
          body: form,
        });
        const payload = (await response.json()) as { text?: string; error?: string };
        if (!response.ok) throw new Error(payload.error ?? "Could not hear that");
        if (!payload.text || payload.text.length < 2) {
          throw new Error("I didn't catch a question. Please try again.");
        }
        setMessage(payload.text);
        await askTutor(payload.text);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not hear that");
      } finally {
        setTranscribing(false);
      }
    };
    recorderRef.current = recorder;
    recorder.start();
    setRecording(true);
  }, [askTutor, stopSpeaking]);

  // Poll an in-flight render until the worker finishes (about 5 minutes max).
  const animationJobId = animation?.jobId;
  const animationPending =
    animation?.status === "QUEUED" || animation?.status === "RENDERING";
  useEffect(() => {
    if (!animationJobId || !animationPending) return;
    let polls = 0;
    const timer = window.setInterval(async () => {
      polls += 1;
      try {
        const response = await fetch(`/api/animation/${animationJobId}`);
        if (response.ok) setAnimation((await response.json()) as AnimationJobView);
      } catch {
        // Keep polling; a transient network error should not end the render.
      }
      if (polls >= 100) window.clearInterval(timer);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [animationJobId, animationPending]);

  return (
    <>
      <div className="grid min-h-[calc(100vh-120px)] gap-4 xl:grid-cols-[minmax(320px,0.85fr)_minmax(0,1.5fr)]">
      <section className="flex min-h-[520px] flex-col rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-300">
            Gurukula · AI teacher
          </p>
          <h1 className="mt-2 text-xl font-semibold">Lesson conversation</h1>
          <p className="mt-1 text-sm text-slate-400">
            Your teacher remembers earlier turns in this lesson and builds on
            the course material you have uploaded.
          </p>
        </div>

        <div
          className="mt-5 max-h-[min(48vh,560px)] flex-1 space-y-4 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/80 p-3"
          aria-live="polite"
          aria-label="Saved lesson conversation"
        >
          {messages.length === 0 ? (
            <p className="p-3 text-sm text-slate-500">
              Your lesson is ready. Ask your first question to begin.
            </p>
          ) : (
            messages.map((turn) => (
              <article
                key={turn.id}
                className={`rounded-lg p-3 ${turn.role === "STUDENT" ? "ml-5 bg-slate-800/80" : "mr-3 border border-slate-800 bg-slate-900/80"}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                    {turn.role === "STUDENT" ? "You" : "Gurukula teacher"}
                  </h2>
                  <time
                    className="text-[10px] text-slate-500"
                    dateTime={turn.createdAt}
                  >
                    {new Date(turn.createdAt).toLocaleString()}
                  </time>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-100">
                  {turn.content}
                </p>
                {turn.citations.length > 0 ? (
                  <div className="mt-3 border-t border-slate-700 pt-2">
                    <h3 className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Course evidence
                    </h3>
                    <ul className="mt-2 space-y-2">
                      {turn.citations.map((citation) => (
                        <li
                          key={citation.chunkId}
                          className="text-xs leading-5 text-slate-400"
                        >
                          <span className="font-medium text-slate-300">
                            {citation.title}
                          </span>
                          {citation.pageNumber ? (
                            <span className="ml-2">
                              Page {citation.pageNumber}
                            </span>
                          ) : null}
                          {citation.slideNumber ? (
                            <span className="ml-2">
                              Slide {citation.slideNumber}
                            </span>
                          ) : null}
                          <p>{citation.snippet}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </article>
            ))
          )}
          {busy ? (
            <p
              className="mr-3 rounded-lg border border-brand-900/60 bg-brand-950/30 p-3 text-sm text-brand-200"
              role="status"
            >
              Your teacher is thinking…
            </p>
          ) : null}
        </div>

        <label
          htmlFor="student-question"
          className="mt-5 text-sm font-medium text-slate-200"
        >
          Your question
        </label>
        <textarea
          id="student-question"
          className="mt-2 min-h-28 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm text-slate-100 outline-none transition focus:border-brand-400"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              void askTutor();
            }
          }}
          placeholder="What would you like to understand?"
          maxLength={4_000}
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">
            Ctrl/⌘ + Enter to send · {message.length}/4000
          </span>
          <button
            type="button"
            onClick={() => void toggleRecording()}
            disabled={busy || transcribing || !editor || !boardReady}
            aria-pressed={recording}
            className={`rounded-lg border px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${recording ? "border-red-500 bg-red-950/50 text-red-200" : "border-slate-700 text-slate-200 hover:bg-slate-800"}`}
          >
            {recording ? "■ Stop & send" : transcribing ? "Listening…" : "🎙 Speak"}
          </button>
          <button
            onClick={() => void askTutor()}
            disabled={
              busy || !editor || !boardReady || message.trim().length < 2
            }
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Teaching…" : "Ask tutor"}
          </button>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 text-xs text-slate-400">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={voiceOn}
              onChange={(event) => {
                setVoiceOn(event.target.checked);
                if (!event.target.checked) stopSpeaking();
              }}
            />
            Teacher speaks answers aloud
          </label>
          {speaking ? (
            <button
              type="button"
              onClick={stopSpeaking}
              className="rounded-md border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-800"
            >
              Stop speaking
            </button>
          ) : null}
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm text-red-200"
          >
            {error}
          </div>
        ) : null}
      </section>

      <section className="flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div>
            <h2 className="font-semibold text-slate-100">Virtual whiteboard</h2>
            <p className="mt-0.5 text-xs text-slate-400" aria-live="polite">
              {boardStatus}
            </p>
          </div>
          <button
            type="button"
            onClick={() => editor?.zoomToFit()}
            disabled={!editor}
            className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
          >
            Fit board
          </button>
        </header>
        <div className="min-h-[480px] flex-1">
          <Tldraw
            // v2: boards cached before per-answer sections are rebuilt from the saved events.
            persistenceKey={`gurukula-lesson-v2-${lessonId}`}
            onMount={(mountedEditor) => {
              // Dark board with light ink reads like a chalkboard and matches the app.
              mountedEditor.user.updateUserPreferences({ colorScheme: "dark" });
              setEditor(mountedEditor);
            }}
          />
        </div>
        {animation ? (
          <div className="border-t border-slate-800 p-4">
            <h3 className="text-sm font-semibold text-slate-100">Animation</h3>
            {animation.status === "COMPLETED" && animation.videoUrl ? (
              <video
                key={animation.videoUrl}
                className="mt-2 w-full rounded-lg"
                src={animation.videoUrl}
                controls
                autoPlay={!speaking}
                muted
              />
            ) : (
              <p className="mt-1 text-xs text-slate-400" role="status">
                {animation.status === "FAILED"
                  ? `Could not render the animation${animation.error ? `: ${animation.error}` : ""}.`
                  : "Rendering a short animation for this explanation…"}
              </p>
            )}
          </div>
        ) : null}
      </section>
      </div>
      <div className="mt-4">
        <QuizPanel courseId={courseId} topicId={topicId} topicTitle={topicTitle} />
      </div>
    </>
  );
}
