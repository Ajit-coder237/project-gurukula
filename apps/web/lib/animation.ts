import { z } from "zod";
import { prisma } from "@tutoros/db/client";

// Mirrors SceneSpec in apps/animation-service/app/main.py. The scene is a
// fixed template: text is rendered as data and never becomes Python source.
export const animationConceptTypes = [
  "graphing_functions",
  "calculus_intuition",
  "geometric_transformations",
  "probability_statistics",
  "algorithm_data_structures",
] as const;

export const animationFunctions = [
  "linear",
  "square",
  "cube",
  "sin",
  "cos",
  "exp",
  "log",
] as const;

export const animationSpecSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    steps: z.array(z.string().trim().min(1).max(120)).max(6).default([]),
    function: z.enum(animationFunctions).nullish(),
    points: z
      .array(z.tuple([z.number().finite(), z.number().finite()]))
      .max(20)
      .default([]),
    xRange: z
      .tuple([z.number().min(-50), z.number().max(50)])
      .default([-4, 4]),
  })
  .strict()
  .refine(({ xRange: [min, max] }) => min < max, "xRange must increase")
  .refine(
    ({ points, xRange: [min, max] }) =>
      points.every(([x]) => x >= min && x <= max),
    "points must lie inside xRange",
  );

export const animationRequestSchema = z.object({
  conceptType: z.enum(animationConceptTypes),
  spec: animationSpecSchema,
});

export type AnimationRequestInput = z.infer<typeof animationRequestSchema>;
export type AnimationStatus = "QUEUED" | "RENDERING" | "COMPLETED" | "FAILED";

export interface AnimationJobView {
  jobId: string;
  status: AnimationStatus;
  error?: string;
  videoUrl?: string;
}

const SERVICE_UNAVAILABLE = "Animation service unavailable";

function serviceFetch(path: string, init: RequestInit = {}) {
  const base = process.env.ANIMATION_SERVICE_URL ?? "http://localhost:8001";
  const token = process.env.ANIMATION_SERVICE_TOKEN;
  if (!token) throw new Error("ANIMATION_SERVICE_TOKEN is not configured");
  return fetch(`${base}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
    signal: init.signal ?? AbortSignal.timeout(10_000),
    cache: "no-store",
  });
}

export function toAnimationView(job: {
  id: string;
  status: AnimationStatus;
  error?: string | null;
}): AnimationJobView {
  return {
    jobId: job.id,
    status: job.status,
    ...(job.error ? { error: job.error } : {}),
    ...(job.status === "COMPLETED"
      ? { videoUrl: `/api/animation/${job.id}/video` }
      : {}),
  };
}

/** Records the job, then hands it to the render worker. The DB row is the source of truth. */
export async function queueAnimation(
  lessonId: string,
  request: AnimationRequestInput,
): Promise<AnimationJobView> {
  const job = await prisma.animationJob.create({
    data: {
      lessonId,
      conceptType: request.conceptType,
      prompt: JSON.stringify(request.spec),
      status: "QUEUED",
    },
  });

  try {
    const response = await serviceFetch("/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        job_id: job.id,
        lesson_id: lessonId,
        concept_type: request.conceptType,
        spec: request.spec,
      }),
    });
    if (!response.ok) throw new Error(`worker returned ${response.status}`);
    return toAnimationView(job);
  } catch {
    const failed = await prisma.animationJob.update({
      where: { id: job.id },
      data: { status: "FAILED", error: SERVICE_UNAVAILABLE },
    });
    return toAnimationView(failed);
  }
}

/** Pulls the worker's status into the DB for jobs that are still in flight. */
export async function refreshAnimationJob(job: {
  id: string;
  status: AnimationStatus;
  error?: string | null;
}): Promise<AnimationJobView> {
  if (job.status === "COMPLETED" || job.status === "FAILED") {
    return toAnimationView(job);
  }

  let next: { status: AnimationStatus; error?: string | null };
  try {
    const response = await serviceFetch(`/jobs/${encodeURIComponent(job.id)}`);
    if (response.status === 404) {
      // The worker lost the job (e.g. its volume was wiped); stop polling.
      next = { status: "FAILED", error: "Render job was lost; please retry" };
    } else if (!response.ok) {
      return toAnimationView(job);
    } else {
      const body = (await response.json()) as {
        status: AnimationStatus;
        error?: string | null;
      };
      next = {
        status: body.status,
        // Worker stderr can hold paths and stack traces; keep it server-side.
        error: body.status === "FAILED" ? "Rendering failed" : null,
      };
    }
  } catch {
    return toAnimationView(job);
  }

  if (next.status === job.status) return toAnimationView(job);
  const updated = await prisma.animationJob.update({
    where: { id: job.id },
    data: { status: next.status, error: next.error ?? null },
  });
  return toAnimationView(updated);
}

/** Streams a finished video from the private worker, passing Range through for seeking. */
export function fetchAnimationVideo(jobId: string, range: string | null) {
  return serviceFetch(`/jobs/${encodeURIComponent(jobId)}/video`, {
    headers: range ? { Range: range } : {},
    // The timeout covers the whole body, so give streaming more room.
    signal: AbortSignal.timeout(120_000),
  });
}
