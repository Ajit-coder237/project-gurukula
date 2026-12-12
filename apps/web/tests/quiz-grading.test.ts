import { describe, expect, it } from "vitest";
import {
  gradeQuizSubmission,
  QuizGradingError,
  type GradedQuizQuestion,
} from "../lib/quiz-grading";

const questions: GradedQuizQuestion[] = [
  {
    id: "q-mcq",
    questionType: "MCQ",
    options: ["Option A", "Option B", "Option C"],
    answerKey: { correctOption: "Option B" },
    explanation: "Option B follows from the definition.",
  },
  {
    id: "q-short",
    questionType: "SHORT_ANSWER",
    options: null,
    answerKey: { acceptedAnswers: ["central limit theorem", "CLT"] },
    explanation:
      "The central limit theorem describes the limiting distribution.",
  },
];

describe("gradeQuizSubmission", () => {
  it("grades MCQ and short answers and returns only learner-safe feedback", () => {
    const result = gradeQuizSubmission(questions, {
      "q-mcq": "Option B",
      "q-short": "  CENTRAL   LIMIT THEOREM ",
    });

    expect(result.score).toBe(100);
    expect(result.correctCount).toBe(2);
    expect(result.totalQuestions).toBe(2);
    expect(result.incorrectQuestionIds).toEqual([]);
    expect(result.results[0]).toMatchObject({
      questionId: "q-mcq",
      isCorrect: true,
      correctAnswer: "Option B",
    });
    expect(result.results[1]?.isCorrect).toBe(true);
    expect(result.responses).toEqual({
      "q-mcq": "Option B",
      "q-short": "CENTRAL   LIMIT THEOREM",
    });
    expect(JSON.stringify(result)).not.toContain("answerKey");
  });

  it("records unanswered and incorrect questions without marking them correct", () => {
    const result = gradeQuizSubmission(questions, {
      "q-mcq": "Option A",
    });

    expect(result.score).toBe(0);
    expect(result.correctCount).toBe(0);
    expect(result.incorrectQuestionIds).toEqual(["q-mcq", "q-short"]);
    expect(result.results[1]?.submittedAnswer).toBe("");
  });

  it("supports an MCQ answer key expressed as an option index", () => {
    const result = gradeQuizSubmission(
      [
        {
          ...questions[0]!,
          answerKey: { correctOptionIndex: 2 },
        },
      ],
      { "q-mcq": "Option C" },
    );

    expect(result.score).toBe(100);
    expect(result.results[0]?.correctAnswer).toBe("Option C");
  });

  it("rejects answer IDs that do not belong to the quiz", () => {
    expect(() =>
      gradeQuizSubmission(questions, { "another-user-question": "answer" }),
    ).toThrow(QuizGradingError);
  });

  it("fails closed when an answer key cannot be interpreted safely", () => {
    expect(() =>
      gradeQuizSubmission(
        [{ ...questions[0]!, answerKey: { secret: "unknown format" } }],
        { "q-mcq": "Option A" },
      ),
    ).toThrow(/cannot be graded safely/i);
  });

  it("does not grade unsupported question types", () => {
    expect(() =>
      gradeQuizSubmission(
        [
          {
            ...questions[0]!,
            questionType: "ESSAY",
          },
        ],
        { "q-mcq": "some text" },
      ),
    ).toThrow(QuizGradingError);
  });
});
