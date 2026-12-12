import { z } from "zod";

const tutorOutputSchema = z
  .object({
    answer: z.string().trim().min(1),
    checkForUnderstanding: z.string().trim().min(1),
    practiceTask: z.string().trim().min(1),
    whiteboardActions: z.array(z.unknown()).max(8),
    // Validated separately so a bad animation never discards the answer.
    animation: z.unknown().optional(),
  })
  .strict();

export type TutorStructuredOutput = z.infer<typeof tutorOutputSchema>;

export class TutorConfigurationError extends Error {
  constructor() {
    super(
      "The tutor service is not configured. Please contact the administrator.",
    );
    this.name = "TutorConfigurationError";
  }
}

export class TutorTimeoutError extends Error {
  constructor() {
    super("The tutor took too long to respond. Please try again.");
    this.name = "TutorTimeoutError";
  }
}

export class TutorProviderError extends Error {
  constructor() {
    super(
      "The tutor service is temporarily unavailable. Please try again shortly.",
    );
    this.name = "TutorProviderError";
  }
}

export class TutorRefusalError extends Error {
  constructor() {
    super(
      "I can't safely help with that request. Please rephrase your question.",
    );
    this.name = "TutorRefusalError";
  }
}

export class TutorOutputError extends Error {
  constructor() {
    super(
      "The tutor couldn't produce a valid teaching response. Please try again.",
    );
    this.name = "TutorOutputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts a refusal from the Responses API output without trusting its shape. */
export function extractTutorRefusal(output: unknown): string | null {
  if (!Array.isArray(output)) return null;

  for (const item of output) {
    if (
      !isRecord(item) ||
      item.type !== "message" ||
      !Array.isArray(item.content)
    ) {
      continue;
    }

    for (const part of item.content) {
      if (
        isRecord(part) &&
        part.type === "refusal" &&
        typeof part.refusal === "string" &&
        part.refusal.trim().length > 0
      ) {
        return part.refusal.trim();
      }
    }
  }

  return null;
}

/** Parses and validates model output before it reaches persistence or the UI. */
export function parseTutorOutput(
  outputText: string | null,
): TutorStructuredOutput {
  if (!outputText?.trim()) throw new TutorOutputError();

  let decoded: unknown;
  try {
    decoded = JSON.parse(outputText);
  } catch {
    throw new TutorOutputError();
  }

  const parsed = tutorOutputSchema.safeParse(decoded);
  if (!parsed.success) throw new TutorOutputError();
  return parsed.data;
}

/** Ensures missing retrieval evidence is disclosed independently of model wording. */
export function discloseInsufficientEvidence(
  answer: string,
  retrievedChunkCount: number,
): string {
  if (retrievedChunkCount > 0) return answer;

  return [
    "I couldn't find relevant supporting material in this lesson's uploaded course sources. The explanation below is general guidance and has not been verified against your course materials.",
    answer,
  ].join("\n\n");
}

export function isTutorTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    /timeout|timed out|abort/i.test(error.name) ||
    /timeout|timed out|aborted/i.test(error.message)
  );
}
