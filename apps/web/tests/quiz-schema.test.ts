import { describe, expect, it } from "vitest";
import { generatedQuizSchema } from "../lib/quiz-schema";

describe("generated quiz schema", () => {
  it("accepts canonical MCQ and short-answer keys", () => {
    const result = generatedQuizSchema.safeParse({
      questions: [
        {
          prompt: "Which option is correct?",
          questionType: "MCQ",
          options: ["First", "Second", "Third"],
          answerKey: { correctOption: "Second" },
          explanation: "The second option is correct.",
        },
        {
          prompt: "Name the theorem.",
          questionType: "SHORT_ANSWER",
          answerKey: { acceptedAnswers: ["Central limit theorem", "CLT"] },
          explanation: "This is the central limit theorem.",
        },
      ],
    });

    expect(result.success).toBe(true);
  });

  it("rejects an MCQ answer that is not one of its options", () => {
    const result = generatedQuizSchema.safeParse({
      questions: [
        {
          prompt: "Which option is correct?",
          questionType: "MCQ",
          options: ["First", "Second", "Third"],
          answerKey: { correctOption: "Fourth" },
          explanation: "An explanation.",
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects duplicate MCQ options after Unicode and case normalization", () => {
    const result = generatedQuizSchema.safeParse({
      questions: [
        {
          prompt: "Choose one.",
          questionType: "MCQ",
          options: ["Answer", " answer ", "Other"],
          answerKey: { correctOption: "Answer" },
          explanation: "An explanation.",
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects unexpected answer-key fields", () => {
    const result = generatedQuizSchema.safeParse({
      questions: [
        {
          prompt: "Choose one.",
          questionType: "MCQ",
          options: ["First", "Second", "Third"],
          answerKey: { correctOption: "First", hidden: "unexpected" },
          explanation: "An explanation.",
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects options on short-answer questions", () => {
    const result = generatedQuizSchema.safeParse({
      questions: [
        {
          prompt: "Explain briefly.",
          questionType: "SHORT_ANSWER",
          options: ["Not allowed"],
          answerKey: { acceptedAnswers: ["Expected"] },
          explanation: "An explanation.",
        },
      ],
    });

    expect(result.success).toBe(false);
  });
});
