import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST } from "../app/api/quiz/[quizId]/attempts/[attemptId]/confidence/route";

const txMocks = vi.hoisted(() => ({
  claimAttempt: vi.fn(),
  findMastery: vi.fn(),
  upsertMastery: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    quiz: { findFirst: vi.fn() },
    quizAttempt: { findFirst: vi.fn() },
    $transaction: vi.fn((callback: (tx: any) => unknown) =>
      callback({
        quizAttempt: { updateMany: txMocks.claimAttempt },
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

function request(body: unknown) {
  return new Request(
    "http://localhost/api/quiz/quiz-1/attempts/attempt-1/confidence",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

const context = {
  params: Promise.resolve({ quizId: "quiz-1", attemptId: "attempt-1" }),
};

describe("post-quiz confidence reflection API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "user-1",
    } as never);
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
      topicId: "topic-1",
    } as never);
    vi.mocked(prisma.quizAttempt.findFirst).mockResolvedValue({
      id: "attempt-1",
      selfReportedConfidence: null,
    } as never);
    txMocks.claimAttempt.mockResolvedValue({ count: 1 });
    txMocks.findMastery.mockResolvedValue({ confidence: 0.5 });
    txMocks.upsertMastery.mockResolvedValue({});
  });

  it("requires authentication", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);
    const response = await POST(request({ confidenceRating: 4 }), context);
    expect(response.status).toBe(401);
    expect(prisma.quiz.findFirst).not.toHaveBeenCalled();
  });

  it("rejects ratings outside the 1-to-5 range", async () => {
    const response = await POST(request({ confidenceRating: 6 }), context);
    expect(response.status).toBe(400);
    expect(prisma.quizAttempt.findFirst).not.toHaveBeenCalled();
  });

  it("does not expose or update another learner's quiz", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue(null);
    const response = await POST(request({ confidenceRating: 4 }), context);
    expect(response.status).toBe(404);
    expect(prisma.quiz.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "quiz-1", course: { userId: "user-1" } },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing quiz before looking up the attempt", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue(null);

    const response = await POST(request({ confidenceRating: 4 }), context);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Quiz not found" });
    expect(prisma.quizAttempt.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for an attempt that does not belong to the authenticated learner", async () => {
    vi.mocked(prisma.quizAttempt.findFirst).mockResolvedValue(null);

    const response = await POST(request({ confidenceRating: 4 }), context);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Quiz attempt not found" });
    expect(prisma.quizAttempt.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "attempt-1", quizId: "quiz-1", userId: "user-1" },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("allows one reflection and updates the attempt and mastery atomically", async () => {
    const response = await POST(request({ confidenceRating: 5 }), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      attemptId: "attempt-1",
      confidenceRating: 5,
      saved: true,
    });
    expect(txMocks.claimAttempt).toHaveBeenCalledWith({
      where: { id: "attempt-1", selfReportedConfidence: null },
      data: { selfReportedConfidence: 5 },
    });
    expect(txMocks.upsertMastery).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_topicId: { userId: "user-1", topicId: "topic-1" },
        },
        create: expect.objectContaining({
          confidence: 0.538,
          evidence:
            "Learner self-assessment after quiz attempt attempt-1: 5/5.",
        }),
        update: {
          confidence: 0.538,
          evidence:
            "Learner self-assessment after quiz attempt attempt-1: 5/5.",
        },
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("prevents a second reflection for the same attempt", async () => {
    vi.mocked(prisma.quizAttempt.findFirst).mockResolvedValue({
      id: "attempt-1",
      selfReportedConfidence: 4,
    } as never);
    const response = await POST(request({ confidenceRating: 5 }), context);
    expect(response.status).toBe(409);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns conflict when a concurrent request already claimed the reflection", async () => {
    txMocks.claimAttempt.mockResolvedValue({ count: 0 });

    const response = await POST(request({ confidenceRating: 5 }), context);

    expect(response.status).toBe(409);
    expect(txMocks.upsertMastery).not.toHaveBeenCalled();
  });

  it("maps a serializable transaction conflict to a safe duplicate response", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValueOnce({
      code: "P2034",
    } as never);

    const response = await POST(request({ confidenceRating: 5 }), context);

    expect(response.status).toBe(409);
    expect(txMocks.upsertMastery).not.toHaveBeenCalled();
  });

  it("stores a reflection for a course-level quiz without changing topic mastery", async () => {
    vi.mocked(prisma.quiz.findFirst).mockResolvedValue({
      id: "quiz-1",
      topicId: null,
    } as never);
    const response = await POST(request({ confidenceRating: 3 }), context);
    expect(response.status).toBe(200);
    expect(txMocks.claimAttempt).toHaveBeenCalled();
    expect(txMocks.findMastery).not.toHaveBeenCalled();
    expect(txMocks.upsertMastery).not.toHaveBeenCalled();
  });
});
