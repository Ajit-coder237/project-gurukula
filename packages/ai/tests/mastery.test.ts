import { describe, expect, it } from "vitest";
import {
  applyAssessmentEvidence,
  applySelfAssessmentEvidence,
  applyMasteryDelta,
  spacedReviewDays,
} from "../src/mastery";

describe("mastery utils", () => {
  it("clamps mastery between 0 and 1", () => {
    expect(
      applyMasteryDelta(0.95, {
        topicId: "t1",
        confidenceDelta: 0.2,
        evidence: "great",
      }),
    ).toBe(1);
    expect(
      applyMasteryDelta(0.05, {
        topicId: "t1",
        confidenceDelta: -0.2,
        evidence: "struggle",
      }),
    ).toBe(0);
  });

  it("returns spaced intervals", () => {
    expect(spacedReviewDays(0.2)).toBe(1);
    expect(spacedReviewDays(0.5)).toBe(3);
    expect(spacedReviewDays(0.7)).toBe(7);
    expect(spacedReviewDays(0.95)).toBe(14);
  });

  it("updates confidence upward from verified quiz evidence", () => {
    expect(applyAssessmentEvidence(0.5, 3, 3)).toBe(0.714);
  });

  it("updates confidence downward after weak assessment evidence", () => {
    expect(applyAssessmentEvidence(0.8, 0, 3)).toBe(0.457);
  });

  it("dampens short quizzes and stays within confidence bounds", () => {
    expect(applyAssessmentEvidence(0, 1, 1)).toBe(0.2);
    expect(applyAssessmentEvidence(1, 0, 1)).toBe(0.8);
  });

  it("incorporates post-quiz confidence with a lower weight than graded evidence", () => {
    expect(applySelfAssessmentEvidence(0.5, 5)).toBe(0.538);
    expect(applySelfAssessmentEvidence(0.5, 1)).toBe(0.462);
    expect(applySelfAssessmentEvidence(0.5, 3)).toBe(0.5);
  });

  it("rejects invalid self-assessment ratings", () => {
    expect(() => applySelfAssessmentEvidence(0.5, 0)).toThrow(RangeError);
    expect(() => applySelfAssessmentEvidence(0.5, 6)).toThrow(RangeError);
    expect(() => applySelfAssessmentEvidence(0.5, 2.5)).toThrow(RangeError);
  });

  it("rejects invalid confidence and assessment counts", () => {
    expect(() => applyAssessmentEvidence(-0.1, 1, 2)).toThrow(RangeError);
    expect(() => applyAssessmentEvidence(0.5, 3, 2)).toThrow(RangeError);
    expect(() => applyAssessmentEvidence(0.5, 1, 0)).toThrow(RangeError);
    expect(() => applyAssessmentEvidence(0.5, 1.5, 2)).toThrow(RangeError);
  });
});
