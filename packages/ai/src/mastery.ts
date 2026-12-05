import type { MasteryDelta } from "@tutoros/types";

export function applyMasteryDelta(current: number, delta: MasteryDelta): number {
  const next = current + delta.confidenceDelta;
  return Math.max(0, Math.min(1, Number(next.toFixed(3))));
}

/**
 * Update topic confidence from a verified quiz outcome.
 *
 * Four prior pseudo-observations dampen the effect of very short quizzes.
 * This is a bounded moving estimate, not a claim that quiz accuracy is a
 * perfectly calibrated probability of mastery.
 */
export function applyAssessmentEvidence(
  currentConfidence: number,
  correctCount: number,
  totalQuestions: number,
): number {
  if (
    !Number.isFinite(currentConfidence) ||
    currentConfidence < 0 ||
    currentConfidence > 1
  ) {
    throw new RangeError("Current mastery confidence must be between 0 and 1.");
  }
  if (
    !Number.isInteger(correctCount) ||
    !Number.isInteger(totalQuestions) ||
    totalQuestions < 1 ||
    correctCount < 0 ||
    correctCount > totalQuestions
  ) {
    throw new RangeError("Assessment counts must be valid integers.");
  }

  const priorStrength = 4;
  const updated =
    (currentConfidence * priorStrength + correctCount) /
    (priorStrength + totalQuestions);
  return Math.max(0, Math.min(1, Number(updated.toFixed(3))));
}

export function spacedReviewDays(mastery: number): number {
  if (mastery < 0.35) return 1;
  if (mastery < 0.6) return 3;
  if (mastery < 0.8) return 7;
  return 14;
}

/**
 * Incorporate an explicit post-assessment learner confidence rating.
 * This signal has lower weight than objectively graded quiz evidence.
 */
export function applySelfAssessmentEvidence(
  currentConfidence: number,
  rating: number,
): number {
  if (!Number.isFinite(currentConfidence) || currentConfidence < 0 || currentConfidence > 1) {
    throw new RangeError("Current mastery confidence must be between 0 and 1.");
  }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new RangeError("Self-assessment rating must be an integer from 1 to 5.");
  }
  const normalizedRating = (rating - 1) / 4;
  const priorStrength = 12;
  const updated = (currentConfidence * priorStrength + normalizedRating) / (priorStrength + 1);
  return Math.max(0, Math.min(1, Number(updated.toFixed(3))));
}
