import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { GET, POST } from "../app/api/quiz/[quizId]/attempts/route";

const txMocks = vi.hoisted(() => ({
  createAttempt: vi.fn(),
  findMastery: vi.fn(),
  upsertMastery: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    quiz: { findFirst: vi.fn() },
    quizAttempt: { findMany: vi.fn() },
    $transaction: vi.fn((callback: (tx: any) => unknown) =>
      callback({
        quizAttempt: { create: txMocks.createAttempt },
        masteryRecord: {
          findUnique: txMocks.findMastery,
          upsert: txMocks.upsertMastery,
        },
      }),
    ),
  },
}));

vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

const question = {
  id: "question-1",
  questionType: "MCQ",
  options: ["Kathmandu", "Pokhara", "Biratnagar"],
  answerKey: { correctOption: "Kathmandu" },
  explanation: "Kathmandu is the capital of Nepal.",
};

function postRequest(body: unknown) {
  return new Request("http://localhost/api/quiz/quiz-1/attempts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("quiz attempt API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "user-1",
    } as never);
    txMocks.findMastery.mockResolvedValue(null);
    txMocks.upsertMastery.mockResolvedValue({});
  });

  it("requires authentication before looking up a quiz", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(
      postRequest({ responses: { "question-1": "Kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-1" }) },
    );

    expect(response.status).toBe(401);
    expect(prisma.quiz.findFirst).not.toHaveBeenCalled();
  });

  it("does not allow a learner to submit an attempt for another user's quiz", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue(null);

    const response = await POST(
      postRequest({ responses: { "question-1": "Kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-1" }) },
    );

    expect(response.status).toBe(404);
    expect(prisma.quiz.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "quiz-1", course: { userId: "user-1" } },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing quiz on attempt submission and history reads", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue(null);

    const postResponse = await POST(
      postRequest({ responses: { "question-1": "Kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-missing" }) },
    );
    const getResponse = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ quizId: "quiz-missing" }),
    });

    expect(postResponse.status).toBe(404);
    expect(await postResponse.json()).toEqual({ error: "Quiz not found" });
    expect(getResponse.status).toBe(404);
    expect(await getResponse.json()).toEqual({ error: "Quiz not found" });
    expect(prisma.quizAttempt.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("grades, persists the attempt, and updates topic mastery atomically", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
      topicId: "topic-1",
      questions: [question],
    } as never);
    txMocks.createAttempt.mockResolvedValue({
      id: "attempt-1",
      createdAt: new Date("2026-12-05T12:00:00.000Z"),
    });

    const response = await POST(
      postRequest({ responses: { "question-1": "kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-1" }) },
    );
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body).toMatchObject({
      attemptId: "attempt-1",
      score: 100,
      correctCount: 1,
      totalQuestions: 1,
      results: [
        {
          questionId: "question-1",
          isCorrect: true,
          correctAnswer: "Kathmandu",
        },
      ],
    });
    expect(txMocks.createAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          quizId: "quiz-1",
          userId: "user-1",
          score: 100,
          responses: { "question-1": "kathmandu" },
          misconceptions: [],
        },
      }),
    );
    expect(txMocks.upsertMastery).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_topicId: { userId: "user-1", topicId: "topic-1" },
        },
        create: expect.objectContaining({
          userId: "user-1",
          topicId: "topic-1",
          confidence: 0.6,
          evidence: "Quiz attempt attempt-1: 1/1 correct (100%).",
        }),
        update: {
          confidence: 0.6,
          evidence: "Quiz attempt attempt-1: 1/1 correct (100%).",
        },
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("does not update topic mastery when a quiz has no topic", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
      topicId: null,
      questions: [question],
    } as never);
    txMocks.createAttempt.mockResolvedValue({
      id: "attempt-2",
      createdAt: new Date("2026-12-05T12:00:00.000Z"),
    });

    const response = await POST(
      postRequest({ responses: { "question-1": "Kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-1" }) },
    );

    expect(response.status).toBe(201);
    expect(txMocks.createAttempt).toHaveBeenCalled();
    expect(txMocks.findMastery).not.toHaveBeenCalled();
    expect(txMocks.upsertMastery).not.toHaveBeenCalled();
  });

  it("fails closed and does not persist an attempt for unsupported answer keys", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
      topicId: "topic-1",
      questions: [{ ...question, answerKey: { unknownFormat: "secret" } }],
    } as never);

    const response = await POST(
      postRequest({ responses: { "question-1": "Kathmandu" } }),
      { params: Promise.resolve({ quizId: "quiz-1" }) },
    );

    expect(response.status).toBe(422);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns only the signed-in learner's recent score history", async () => {
    const createdAt = new Date("2026-12-05T12:00:00.000Z");
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
    } as never);
    vi.mocked(prisma.quizAttempt.findMany).mockResolvedValue([
      { id: "attempt-1", score: 75, createdAt },
    ] as never);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ quizId: "quiz-1" }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      attempts: [
        {
          id: "attempt-1",
          score: 75,
          submittedAt: createdAt.toISOString(),
        },
      ],
    });
    expect(prisma.quizAttempt.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { quizId: "quiz-1", userId: "user-1" },
        take: 20,
      }),
    );
    expect(JSON.stringify(body)).not.toContain("responses");
    expect(JSON.stringify(body)).not.toContain("answerKey");
  });
});
