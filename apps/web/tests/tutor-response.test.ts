import { describe, expect, it } from "vitest";
import {
  discloseInsufficientEvidence,
  extractTutorRefusal,
  isTutorTimeout,
  parseTutorOutput,
  TutorOutputError,
} from "../lib/tutor-response";

const validOutput = {
  answer: "A limit is the value a function approaches.",
  checkForUnderstanding: "What value does the function approach?",
  practiceTask: "Evaluate the limit of x + 2 as x approaches 3.",
  whiteboardActions: [],
};

describe("tutor response safety", () => {
  it("accepts a complete structured teaching response", () => {
    expect(parseTutorOutput(JSON.stringify(validOutput))).toEqual(validOutput);
  });

  it("rejects empty or malformed JSON output with a safe error", () => {
    expect(() => parseTutorOutput(null)).toThrow(TutorOutputError);
    expect(() => parseTutorOutput("not-json")).toThrow(TutorOutputError);
  });

  it("rejects missing fields, invalid fields, and unexpected properties", () => {
    expect(() =>
      parseTutorOutput(JSON.stringify({ answer: "Only an answer" })),
    ).toThrow(TutorOutputError);

    expect(() =>
      parseTutorOutput(
        JSON.stringify({ ...validOutput, unexpected: "must not pass" }),
      ),
    ).toThrow(TutorOutputError);
  });

  it("detects a refusal in the Responses API output structure", () => {
    expect(
      extractTutorRefusal([
        {
          type: "message",
          content: [{ type: "refusal", refusal: "I cannot help with that." }],
        },
      ]),
    ).toBe("I cannot help with that.");
  });

  it("does not misclassify normal text as a refusal", () => {
    expect(
      extractTutorRefusal([
        {
          type: "message",
          content: [{ type: "output_text", text: "Here is the explanation." }],
        },
      ]),
    ).toBeNull();
  });

  it("discloses when no course evidence was retrieved", () => {
    const answer = discloseInsufficientEvidence("A general explanation.", 0);
    expect(answer).toContain("couldn't find relevant supporting material");
    expect(answer).toContain("general guidance");
    expect(answer).toContain("A general explanation.");
  });

  it("does not add an insufficient-evidence warning when sources were retrieved", () => {
    expect(discloseInsufficientEvidence("A grounded explanation.", 2)).toBe(
      "A grounded explanation.",
    );
  });

  it("recognizes timeout and abort failures", () => {
    expect(isTutorTimeout(new Error("request timed out"))).toBe(true);
    expect(
      isTutorTimeout(
        Object.assign(new Error("stopped"), { name: "AbortError" }),
      ),
    ).toBe(true);
    expect(isTutorTimeout(new Error("invalid request"))).toBe(false);
  });
});
