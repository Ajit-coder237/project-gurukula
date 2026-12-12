"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useState } from "react";

const LEVELS = [
  { value: "SCHOOL", label: "School", hint: "Grades 1–12" },
  { value: "UNDERGRADUATE", label: "Undergraduate", hint: "Bachelor's courses" },
  { value: "GRADUATE", label: "Graduate", hint: "Master's and PhD" },
  { value: "PROFESSIONAL", label: "Professional", hint: "Certifications, work skills" },
] as const;

const GOALS = [
  { value: "PASS_EXAM", label: "Pass an exam", hint: "Focus on what gets tested" },
  { value: "DEEP_UNDERSTANDING", label: "Understand deeply", hint: "Intuition and the why" },
  { value: "HOMEWORK_HELP", label: "Homework help", hint: "Work through problems" },
  { value: "REVISION", label: "Revise", hint: "Quick refreshers and practice" },
] as const;

function ChoiceGroup({
  name,
  legend,
  options,
  defaultValue,
}: {
  name: string;
  legend: string;
  options: readonly { value: string; label: string; hint: string }[];
  defaultValue: string;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium text-slate-200">{legend}</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 transition hover:border-slate-600 has-[:checked]:border-brand-400 has-[:checked]:bg-brand-500/10"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              defaultChecked={option.value === defaultValue}
              className="mt-1 accent-brand-500"
            />
            <span>
              <span className="block text-sm font-medium text-slate-100">{option.label}</span>
              <span className="block text-xs text-slate-400">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function NewCoursePage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function onSubmit(formData: FormData) {
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/courses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: String(formData.get("title") ?? "").trim(),
          level: formData.get("level"),
          learningGoal: formData.get("learningGoal"),
        }),
      });
      const payload = (await response.json()) as { courseId?: string; error?: string };
      if (!response.ok || !payload.courseId) {
        throw new Error(
          response.status === 401
            ? "Please sign in to create a course."
            : "Could not create the course. Check the title and try again.",
        );
      }
      // Next step after creating a course is uploading its material.
      router.push(`/courses/${payload.courseId}` as Route);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the course.");
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-10">
      <Link href="/" className="text-sm text-slate-400 hover:text-slate-200">
        ← Back to courses
      </Link>
      <h1 className="mt-4 text-3xl font-semibold">New course</h1>
      <p className="mt-2 text-slate-400">
        Name your course and tell your teacher who it is for. You will upload the syllabus,
        notes or slides on the next screen.
      </p>

      <form
        // Not `action`: React 19 resets the form after an action, which would wipe input on errors.
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit(new FormData(event.currentTarget));
        }}
        className="mt-8 space-y-7 rounded-2xl border border-slate-800 bg-slate-900/60 p-6"
      >
        <div>
          <label htmlFor="title" className="text-sm font-medium text-slate-200">
            Course title
          </label>
          <input
            id="title"
            required
            minLength={2}
            maxLength={120}
            name="title"
            autoFocus
            placeholder="e.g. Grade 11 Physics, Calculus I"
            className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-brand-400"
          />
        </div>

        <ChoiceGroup name="level" legend="Level" options={LEVELS} defaultValue="UNDERGRADUATE" />
        <ChoiceGroup
          name="learningGoal"
          legend="What do you want from it?"
          options={GOALS}
          defaultValue="DEEP_UNDERSTANDING"
        />

        {error ? (
          <p role="alert" className="rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm text-red-200">
            {error}
          </p>
        ) : null}

        <div className="flex items-center justify-end gap-3">
          <Link href="/" className="rounded-lg px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">
            Cancel
          </Link>
          <button
            disabled={saving}
            className="rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:opacity-60"
          >
            {saving ? "Creating…" : "Create course"}
          </button>
        </div>
      </form>
    </main>
  );
}
