import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST } from "../app/api/quiz/route";

const openAiCreate = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  findCourse: vi.fn(),
  findTopic: vi.fn(),
  createQuiz: vi.fn(),
}));

vi.mock("openai", () => ({
  default: vi.fn().mockImplementation(() => ({
    chat: { completions: { create: openAiCreate } },
  })),
}));
vi.mock("@/lib/ai-provider", () => import("../lib/ai-provider"));
vi.mock("@tutoros/db/client", () => ({
  prisma: {
    course: { findFirst: db.findCourse },
    topic: { findFirst: db.findTopic },
    quiz: { create: db.createQuiz },
  },
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/quiz-schema", () => import("../lib/quiz-schema"));
vi.mock("@/lib/quiz-response", () => ({
  toStudentQuiz: (quiz: {
    id: string;
    courseId: string;
    topicId: string | null;
    title: string;
    createdAt: Date;
    questions: Array<{
      id: string;
      prompt: string;
      questionType: string;
      options: string[] | null;
      orderIndex: number;
    }>;
  }) => ({
    id: quiz.id,
    courseId: quiz.courseId,
    topicId: quiz.topicId,
    title: quiz.title,
    createdAt: quiz.createdAt.toISOString(),
    questions: quiz.questions.map(
      ({ id, prompt, questionType, options, orderIndex }) => ({
        id,
        prompt,
        questionType,
        options,
        orderIndex,
      }),
    ),
  }),
}));

const request = (
  body: Record<string, unknown> = {
    courseId: "course-owned",
    topicId: "topic-owned",
    title: "Derivatives practice",
  },
) =>
  new Request("http://localhost/api/quiz", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("quiz generation route ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    openAiCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({
        questions: [
          {
            prompt: "What does a derivative represent?",
            questionType: "MCQ",
            options: [
              "Instantaneous rate of change",
              "Area under a curve",
              "A constant",
            ],
            answerKey: { correctOption: "Instantaneous rate of change" },
            explanation: "A derivative measures instantaneous change.",
          },
        ],
      }) } }],
    });
    db.findCourse.mockResolvedValue({ id: "course-owned" });
    db.findTopic.mockResolvedValue({ title: "Derivatives" });
    db.createQuiz.mockResolvedValue({
      id: "quiz-1",
      courseId: "course-owned",
      topicId: "topic-owned",
      title: "Derivatives practice",
      createdAt: new Date("2026-12-07T10:00:00.000Z"),
      questions: [
        {
          id: "question-1",
          prompt: "What does a derivative represent?",
          questionType: "MCQ",
          options: [
            "Instantaneous rate of change",
            "Area under a curve",
            "A constant",
          ],
          orderIndex: 0,
          answerKey: { correctOption: "Instantaneous rate of change" },
          explanation: "Private grading explanation.",
        },
      ],
    });
  });

  it("returns 404 for a missing course before invoking the quiz provider", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Course not found" });
    expect(db.findCourse).toHaveBeenCalledWith({
      where: { id: "course-owned", userId: "owner-1" },
      select: { id: true },
    });
    expect(openAiCreate).not.toHaveBeenCalled();
    expect(db.createQuiz).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing topic inside the owned course", async () => {
    db.findTopic.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Topic not found" });
    expect(db.findTopic).toHaveBeenCalledWith({
      where: { id: "topic-owned", courseId: "course-owned" },
      select: { title: true },
    });
    expect(openAiCreate).not.toHaveBeenCalled();
    expect(db.createQuiz).not.toHaveBeenCalled();
  });

  it("generates and persists a quiz for the authenticated course owner", async () => {
    const response = await POST(request());

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      id: "quiz-1",
      courseId: "course-owned",
      topicId: "topic-owned",
      title: "Derivatives practice",
      createdAt: "2026-12-07T10:00:00.000Z",
      questions: [
        {
          id: "question-1",
          prompt: "What does a derivative represent?",
          questionType: "MCQ",
          options: [
            "Instantaneous rate of change",
            "Area under a curve",
            "A constant",
          ],
          orderIndex: 0,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("answerKey");
    expect(JSON.stringify(body)).not.toContain("Private grading explanation");
    expect(db.findCourse).toHaveBeenCalledWith({
      where: { id: "course-owned", userId: "owner-1" },
      select: { id: true },
    });
    expect(openAiCreate).toHaveBeenCalledOnce();
    expect(db.createQuiz).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          courseId: "course-owned",
          topicId: "topic-owned",
          title: "Derivatives practice",
        }),
      }),
    );
  });

  it("accepts a bare question list, as Gemini returns it", async () => {
    const question = {
      prompt: "What is a p-value?",
      questionType: "SHORT_ANSWER",
      answerKey: { acceptedAnswers: ["probability of data as extreme"] },
      explanation: "Under the null hypothesis.",
    };
    openAiCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify([question]) } }],
    });

    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(db.createQuiz).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          questions: { create: [expect.objectContaining({ prompt: "What is a p-value?" })] },
        }),
      }),
    );
  });

  it("returns a readable 502 and saves nothing when the model output is unusable", async () => {
    openAiCreate.mockResolvedValue({
      choices: [{ message: { content: '{"questions": [{"prompt": "x"}]}' } }],
    });

    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The quiz generator returned an unusable quiz. Please try again.",
    });
    expect(db.createQuiz).not.toHaveBeenCalled();
  });
});
