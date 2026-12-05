"use client";

import { Tldraw, type Editor } from "@tldraw/tldraw";
import type { SourceCitation } from "@tutoros/types";
import { useCallback, useEffect, useState } from "react";
import {
  applyWhiteboardEvents,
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

      if (payload.messages?.length) {
        setMessages((current) => [...current, ...payload.messages!].slice(-40));
      }
      setMessage("");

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
            onClick={() => void askTutor()}
            disabled={
              busy || !editor || !boardReady || message.trim().length < 2
            }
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
      <div className="mt-4">
        <QuizPanel courseId={courseId} topicId={topicId} topicTitle={topicTitle} />
      </div>
    </>
  );
}
