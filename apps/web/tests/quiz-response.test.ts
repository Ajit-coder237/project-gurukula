import { describe, expect, it } from "vitest";
import { toStudentQuiz } from "../lib/quiz-response";

describe("student-facing quiz projection", () => {
  it("returns only safe question fields and never exposes answer keys or explanations", () => {
    const quiz = toStudentQuiz({
      id: "quiz-1",
      courseId: "course-1",
      topicId: "topic-1",
      title: "Limits revision",
      createdAt: new Date("2026-12-04T10:00:00.000Z"),
      questions: [
        {
          id: "question-1",
          prompt: "What value does x approach?",
          questionType: "MCQ",
          options: ["1", "2", "3"],
          orderIndex: 0,
          answerKey: { correctOption: "2" },
          explanation: "The correct answer is 2 because...",
        },
      ],
    });

    expect(quiz).toMatchObject({
      id: "quiz-1",
      courseId: "course-1",
      topicId: "topic-1",
      title: "Limits revision",
      createdAt: "2026-12-04T10:00:00.000Z",
      questions: [
        {
          id: "question-1",
          prompt: "What value does x approach?",
          questionType: "MCQ",
          options: ["1", "2", "3"],
          orderIndex: 0,
        },
      ],
    });
    expect(quiz.questions[0]).not.toHaveProperty("answerKey");
    expect(quiz.questions[0]).not.toHaveProperty("explanation");
    expect(JSON.stringify(quiz)).not.toContain("correctOption");
    expect(JSON.stringify(quiz)).not.toContain("The correct answer");
  });

  it("rejects malformed options JSON instead of forwarding nested server data", () => {
    const quiz = toStudentQuiz({
      id: "quiz-3",
      courseId: "course-1",
      topicId: null,
      title: "Malformed quiz",
      createdAt: new Date("2026-12-04T12:00:00.000Z"),
      questions: [
        {
          id: "question-3",
          prompt: "Choose an answer",
          questionType: "MCQ",
          options: { answerKey: "secret", choices: ["A", "B"] },
          orderIndex: 0,
        },
      ],
    });

    expect(quiz.questions[0]?.options).toBeNull();
    expect(JSON.stringify(quiz)).not.toContain("answerKey");
  });

  it("does not expose unexpected server-only fields on the quiz record", () => {
    const quiz = toStudentQuiz({
      id: "quiz-2",
      courseId: "course-1",
      topicId: null,
      title: "General revision",
      createdAt: new Date("2026-12-04T11:00:00.000Z"),
      generatedByLessonId: "private-lesson-id",
      questions: [],
    });

    expect(quiz).not.toHaveProperty("generatedByLessonId");
  });
});
