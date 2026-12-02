"use client";

import { Tldraw, type Editor } from "@tldraw/tldraw";
import { useCallback, useEffect, useState } from "react";
import {
  applyWhiteboardEvents,
  type WhiteboardEventInput,
} from "@/lib/whiteboard/commands";

interface TutorApiResponse {
  answer?: string;
  checkForUnderstanding?: string;
  practiceTask?: string;
  citations?: Array<{
    chunkId: string;
    materialId: string;
    title: string;
    snippet: string;
    pageNumber?: number;
    slideNumber?: number;
    sectionLabel?: string;
  }>;
  whiteboardEvents?: WhiteboardEventInput[];
  error?: string;
}

interface WhiteboardHistoryResponse {
  events: WhiteboardEventInput[];
}

export function LessonClient({ lessonId }: { lessonId: string }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [message, setMessage] = useState("Explain limits intuitively");
  const [answer, setAnswer] = useState("Ask a question to begin tutoring.");
  const [checkForUnderstanding, setCheckForUnderstanding] = useState("");
  const [practiceTask, setPracticeTask] = useState("");
  const [citations, setCitations] = useState<TutorApiResponse["citations"]>([]);
  const [busy, setBusy] = useState(false);
  const [boardReady, setBoardReady] = useState(false);
  const [boardStatus, setBoardStatus] = useState("Connecting to lesson board…");
  const [error, setError] = useState("");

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

  const askTutor = useCallback(async () => {
    const question = message.trim();
    if (!question || busy || !editor || !boardReady) return;

    setBusy(true);
    setError("");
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

      setAnswer(payload.answer ?? "The tutor returned no explanation.");
      setCheckForUnderstanding(payload.checkForUnderstanding ?? "");
      setPracticeTask(payload.practiceTask ?? "");
      setCitations(payload.citations ?? []);

      const events = payload.whiteboardEvents ?? [];
      if (events.length > 0) {
        const replay = applyWhiteboardEvents(editor, events);
        setBoardStatus(
          replay.warnings.length > 0
            ? `Added ${replay.applied} board action(s); ${replay.warnings.length} skipped`
            : `Added ${replay.applied} board action(s)`,
        );
      } else {
        setBoardStatus("Tutor response received · no drawing required");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }, [boardReady, busy, editor, lessonId, message]);

  return (
    <div className="grid min-h-[calc(100vh-120px)] gap-4 xl:grid-cols-[minmax(320px,0.85fr)_minmax(0,1.5fr)]">
      <section className="flex min-h-[520px] flex-col rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-300">
            Gurukula · AI teacher
          </p>
          <h1 className="mt-2 text-xl font-semibold">Lesson conversation</h1>
          <p className="mt-1 text-sm text-slate-400">
            Ask a question. The tutor can explain, check understanding and draw
            on the board.
          </p>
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
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">Ctrl/⌘ + Enter to send</span>
          <button
            onClick={() => void askTutor()}
            disabled={busy || !editor || !boardReady || !message.trim()}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Teaching…" : "Ask tutor"}
          </button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm text-red-200"
          >
            {error}
          </div>
        ) : null}

        <div className="mt-5 flex-1 rounded-lg border border-slate-800 bg-slate-950/80 p-4">
          <h2 className="text-sm font-semibold text-slate-200">
            Teacher’s explanation
          </h2>
          <div className="mt-3 whitespace-pre-wrap text-sm leading-7 text-slate-100">
            {answer}
          </div>
          {checkForUnderstanding ? (
            <div className="mt-5 border-t border-slate-800 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-300">
                Check your understanding
              </h3>
              <p className="mt-2 text-sm leading-6 text-slate-200">
                {checkForUnderstanding}
              </p>
            </div>
          ) : null}
          {practiceTask ? (
            <div className="mt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
                Practice
              </h3>
              <p className="mt-2 text-sm leading-6 text-slate-200">
                {practiceTask}
              </p>
            </div>
          ) : null}
          {citations && citations.length > 0 ? (
            <div className="mt-5 border-t border-slate-800 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Course sources
              </h3>
              <ul className="mt-2 space-y-2">
                {citations.map((citation) => (
                  <li
                    key={citation.chunkId}
                    className="text-xs leading-5 text-slate-400"
                  >
                    <span className="font-medium text-slate-300">
                      {citation.title}
                    </span>
                    <span className="ml-2 text-slate-500">
                      ({citation.chunkId})
                    </span>
                    {citation.pageNumber ? (
                      <span className="ml-2 text-slate-500">
                        Page {citation.pageNumber}
                      </span>
                    ) : null}
                    {citation.slideNumber ? (
                      <span className="ml-2 text-slate-500">
                        Slide {citation.slideNumber}
                      </span>
                    ) : null}
                    <p>{citation.snippet}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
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
            persistenceKey={`gurukula-lesson-${lessonId}`}
            onMount={(mountedEditor) => setEditor(mountedEditor)}
          />
        </div>
      </section>
    </div>
  );
}
