"use client";

import { useState } from "react";

interface QuizQuestion {
  id: string;
  prompt: string;
  questionType: string;
  options: string[] | null;
  orderIndex: number;
}
interface StudentQuiz {
  id: string;
  courseId: string;
  topicId: string | null;
  title: string;
  createdAt: string;
  questions: QuizQuestion[];
}
interface QuestionResult {
  questionId: string;
  isCorrect: boolean;
  submittedAnswer: string;
  correctAnswer: string;
  explanation: string;
}
interface AttemptFeedback {
  attemptId: string;
  submittedAt: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  results: QuestionResult[];
}
interface AttemptSummary {
  id: string;
  score: number;
  submittedAt: string;
}
interface ApiError {
  error?: string;
}

export function QuizPanel({
  courseId,
  topicId,
  topicTitle,
}: {
  courseId: string;
  topicId: string | null;
  topicTitle: string;
}) {
  const [quiz, setQuiz] = useState<StudentQuiz | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<AttemptFeedback | null>(null);
  const [confidenceRating, setConfidenceRating] = useState<number | null>(null);
  const [confidenceSaving, setConfidenceSaving] = useState(false);
  const [confidenceSaved, setConfidenceSaved] = useState(false);
  const [attempts, setAttempts] = useState<AttemptSummary[]>([]);
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function loadHistory(quizId: string) {
    const response = await fetch("/api/quiz/" + encodeURIComponent(quizId) + "/attempts");
    const payload = (await response.json()) as { attempts: AttemptSummary[] } | ApiError;
    if (!response.ok || !("attempts" in payload)) {
      throw new Error("error" in payload ? payload.error ?? "Unable to load attempt history" : "Unable to load attempt history");
    }
    setAttempts(payload.attempts);
  }

  async function generateQuiz() {
    if (creating || submitting) return;
    setCreating(true);
    setError("");
    setFeedback(null);
    setConfidenceRating(null);
    setConfidenceSaved(false);
    try {
      const response = await fetch("/api/quiz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courseId,
          ...(topicId ? { topicId } : {}),
          title: ("Practice: " + topicTitle).slice(0, 160),
        }),
      });
      const payload = (await response.json()) as StudentQuiz | ApiError;
      if (!response.ok || !("questions" in payload)) {
        throw new Error("error" in payload ? payload.error ?? "Unable to generate a quiz" : "Unable to generate a quiz");
      }
      setQuiz(payload);
      setAnswers({});
      setFeedback(null);
      await loadHistory(payload.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to generate a quiz");
    } finally {
      setCreating(false);
    }
  }

  async function submitAttempt() {
    if (!quiz || submitting || feedback) return;
    setSubmitting(true);
    setError("");
    try {
      const responses = Object.fromEntries(
        quiz.questions.map((question) => [question.id, answers[question.id] ?? ""]),
      );
      const response = await fetch("/api/quiz/" + encodeURIComponent(quiz.id) + "/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ responses }),
      });
      const payload = (await response.json()) as AttemptFeedback | ApiError;
      if (!response.ok || !("results" in payload)) {
        throw new Error("error" in payload ? payload.error ?? "Unable to submit this quiz" : "Unable to submit this quiz");
      }
      setFeedback(payload);
      await loadHistory(quiz.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit this quiz");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitConfidenceReflection() {
    if (!quiz || !feedback || confidenceRating === null || confidenceSaving || confidenceSaved) return;
    setConfidenceSaving(true);
    setError("");
    try {
      const response = await fetch(
        "/api/quiz/" + encodeURIComponent(quiz.id) + "/attempts/" +
          encodeURIComponent(feedback.attemptId) + "/confidence",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confidenceRating }),
        },
      );
      const payload = (await response.json()) as { saved: boolean } | ApiError;
      if (!response.ok || !("saved" in payload) || !payload.saved) {
        throw new Error("error" in payload ? payload.error ?? "Unable to save your reflection" : "Unable to save your reflection");
      }
      setConfidenceSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save your reflection");
    } finally {
      setConfidenceSaving(false);
    }
  }

  const resultsByQuestion = new Map(
    (feedback?.results ?? []).map((result) => [result.questionId, result]),
  );

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5" aria-labelledby="quiz-panel-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-300">Practice and assessment</p>
          <h2 id="quiz-panel-title" className="mt-2 text-xl font-semibold">Test your understanding</h2>
          <p className="mt-1 text-sm text-slate-400">Generate a short quiz from this lesson topic. Your answers are graded and saved to your learning history.</p>
        </div>
        <button
          type="button"
          onClick={() => void generateQuiz()}
          disabled={creating || submitting}
          className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {creating ? "Generating…" : quiz ? "Generate another quiz" : "Generate practice quiz"}
        </button>
      </div>

      {error ? <p className="mt-4 rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm text-red-200" role="alert">{error}</p> : null}

      {quiz ? (
        <div className="mt-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div>
              <h3 className="font-semibold text-slate-100">{quiz.title}</h3>
              <p className="mt-1 text-xs text-slate-500">{quiz.questions.length} questions · {topicTitle}</p>
            </div>
            {feedback ? (
              <div className="rounded-lg border border-brand-800 bg-brand-950/40 px-3 py-2 text-right">
                <p className="text-xs text-brand-200">Your score</p>
                <p className="text-2xl font-bold text-white">{feedback.score.toFixed(0)}%</p>
                <p className="text-xs text-slate-400">{feedback.correctCount}/{feedback.totalQuestions} correct</p>
              </div>
            ) : null}
          </div>

          <ol className="space-y-4">
            {quiz.questions.map((question, index) => {
              const result = resultsByQuestion.get(question.id);
              return (
                <li key={question.id} className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 text-xs font-semibold text-brand-300">{index + 1}.</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-6 text-slate-100">{question.prompt}</p>
                      {question.questionType === "MCQ" && question.options?.length ? (
                        <fieldset className="mt-3 space-y-2" disabled={Boolean(feedback) || submitting}>
                          <legend className="sr-only">Answers for question {index + 1}</legend>
                          {question.options.map((option) => (
                            <label key={option} className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-800 px-3 py-2 text-sm text-slate-300 transition hover:border-slate-600 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-950/30">
                              <input
                                type="radio"
                                name={"question-" + question.id}
                                value={option}
                                checked={answers[question.id] === option}
                                onChange={() => setAnswers((current) => ({ ...current, [question.id]: option }))}
                                className="mt-1 accent-brand-500"
                              />
                              <span>{option}</span>
                            </label>
                          ))}
                        </fieldset>
                      ) : (
                        <textarea
                          aria-label={"Answer for question " + (index + 1)}
                          value={answers[question.id] ?? ""}
                          onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))}
                          disabled={Boolean(feedback) || submitting}
                          maxLength={2_000}
                          rows={3}
                          placeholder="Write your answer…"
                          className="mt-3 w-full rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm text-slate-100 outline-none focus:border-brand-400 disabled:opacity-70"
                        />
                      )}
                      {result ? (
                        <div className={"mt-4 rounded-lg border p-3 " + (result.isCorrect ? "border-emerald-900 bg-emerald-950/30" : "border-amber-900 bg-amber-950/30")}>
                          <p className={"text-xs font-semibold uppercase tracking-wide " + (result.isCorrect ? "text-emerald-300" : "text-amber-300")}>{result.isCorrect ? "Correct" : "Review this answer"}</p>
                          <p className="mt-1 text-sm text-slate-200">Expected answer: {result.correctAnswer}</p>
                          <p className="mt-2 text-sm leading-6 text-slate-300">{result.explanation}</p>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {!feedback ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">Unanswered questions are counted as incorrect.</p>
              <button
                type="button"
                onClick={() => void submitAttempt()}
                disabled={submitting || creating}
                className="rounded-lg bg-brand-500 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Grading…" : "Submit answers"}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-500" role="status">
                Attempt saved · {new Date(feedback.submittedAt).toLocaleString()}
              </p>
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
                <p className="text-sm font-medium text-slate-200">How confident do you feel about this topic now?</p>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Rate your confidence from 1 to 5">
                  {[1, 2, 3, 4, 5].map((rating) => (
                    <button key={rating} type="button" aria-pressed={confidenceRating === rating}
                      disabled={confidenceSaved || confidenceSaving}
                      onClick={() => setConfidenceRating(rating)}
                      className={"h-10 w-10 rounded-lg border text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 " + (confidenceRating === rating ? "border-brand-400 bg-brand-500 text-white" : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500")}>
                      {rating}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-slate-500">1 = not confident · 5 = very confident. This reflection is stored separately from your quiz score.</p>
                {confidenceSaved ? (
                  <p className="mt-3 text-sm text-emerald-300" role="status">Reflection saved. It contributes a small, separate signal to topic mastery.</p>
                ) : (
                  <button type="button" onClick={() => void submitConfidenceReflection()}
                    disabled={confidenceRating === null || confidenceSaving}
                    className="mt-3 rounded-lg border border-brand-700 px-4 py-2 text-sm font-semibold text-brand-200 transition hover:bg-brand-950/50 disabled:cursor-not-allowed disabled:opacity-50">
                    {confidenceSaving ? "Saving…" : "Save confidence reflection"}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : null}

      {attempts.length > 0 ? (
        <div className="mt-6 border-t border-slate-800 pt-4">
          <h3 className="text-sm font-semibold text-slate-200">Recent attempts</h3>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {attempts.map((attempt) => (
              <li key={attempt.id} className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                <p className="text-lg font-semibold text-slate-100">{attempt.score.toFixed(0)}%</p>
                <time className="text-xs text-slate-500" dateTime={attempt.submittedAt}>{new Date(attempt.submittedAt).toLocaleString()}</time>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
