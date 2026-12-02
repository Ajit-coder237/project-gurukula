"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const MATERIAL_TYPES = [
  { value: "SYLLABUS", label: "Syllabus" },
  { value: "BOOK", label: "Book / textbook" },
  { value: "NOTES", label: "Class notes" },
  { value: "SLIDES", label: "Presentation slides" },
  { value: "ASSIGNMENT", label: "Assignment" },
  { value: "OTHER", label: "Other" },
] as const;

interface UploadResponse {
  materialId?: string;
  title?: string;
  chunkCount?: number;
  extractedCharacters?: number;
  error?: string;
}

export function CourseMaterialsUpload({ courseId }: { courseId: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [materialType, setMaterialType] = useState<string>("OTHER");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function uploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;

    if (file.size > MAX_FILE_SIZE) {
      setError("Documents are limited to 10 MB.");
      return;
    }

    setBusy(true);
    setError("");
    setStatus(
      "Uploading, extracting pages/slides, and creating search embeddings…",
    );

    try {
      const form = new FormData();
      form.set("file", file);
      form.set("materialType", materialType);

      const response = await fetch(
        "/api/courses/" + encodeURIComponent(courseId) + "/materials",
        { method: "POST", body: form },
      );
      const payload = (await response.json()) as UploadResponse;

      if (!response.ok) {
        throw new Error(
          payload.error ?? "The document could not be processed.",
        );
      }

      setStatus(
        "Added " +
          (payload.title ?? file.name) +
          " · " +
          (payload.chunkCount ?? 0) +
          " searchable chunks created.",
      );
      setFile(null);
      const input = document.getElementById(
        "course-material-file",
      ) as HTMLInputElement | null;
      if (input) input.value = "";
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Upload failed.");
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
      <h2 className="text-lg font-semibold">Course materials</h2>
      <p className="mt-1 text-sm text-slate-400">
        Add a syllabus, textbook, class notes, or lecture slides. Gurukula will
        extract the text, preserve page/slide references, and index it for
        course questions.
      </p>

      <form
        onSubmit={uploadDocument}
        className="mt-4 grid gap-3 sm:grid-cols-[1fr_190px_auto] sm:items-end"
      >
        <div>
          <label
            htmlFor="course-material-file"
            className="mb-1 block text-sm font-medium text-slate-200"
          >
            Document
          </label>
          <input
            id="course-material-file"
            type="file"
            accept=".pdf,.docx,.pptx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setError("");
              setStatus("");
            }}
            disabled={busy}
            className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-100 hover:file:bg-slate-700"
          />
          <p className="mt-1 text-xs text-slate-500">
            PDF, DOCX, PPTX, or UTF-8 TXT · max 10 MB
          </p>
        </div>

        <div>
          <label
            htmlFor="course-material-type"
            className="mb-1 block text-sm font-medium text-slate-200"
          >
            Material type
          </label>
          <select
            id="course-material-type"
            value={materialType}
            onChange={(event) => setMaterialType(event.target.value)}
            disabled={busy}
            className="w-full rounded-md border border-slate-700 bg-slate-950 p-2.5 text-sm text-slate-100"
          >
            {MATERIAL_TYPES.map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="submit"
          disabled={busy || !file}
          className="rounded-md bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Processing…" : "Upload material"}
        </button>
      </form>

      {status ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-3 text-sm text-slate-300"
        >
          {status}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}
    </section>
  );
}
