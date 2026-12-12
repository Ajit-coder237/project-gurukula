import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { tutorRespond } from "@/lib/tutorEngine";
import { POST } from "../app/api/lesson/respond/route";

const db = vi.hoisted(() => ({
  findLesson: vi.fn(),
  findMessages: vi.fn(),
  createMessage: vi.fn(),
  createTutorMessage: vi.fn(),
  createWhiteboardEvent: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    lesson: { findFirst: db.findLesson },
    lessonMessage: { findMany: db.findMessages, create: db.createMessage },
    $transaction: db.transaction,
  },
}));

vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/validation", () => ({
  tutorMessageSchema: { parse: (value: unknown) => value },
}));
vi.mock("@/lib/tutor-response", () => ({
  TutorConfigurationError: class extends Error {},
  TutorOutputError: class extends Error {},
  TutorProviderError: class extends Error {},
  TutorRefusalError: class extends Error {},
  TutorTimeoutError: class extends Error {},
}));
vi.mock("@/lib/tutorEngine", () => ({ tutorRespond: vi.fn() }));
vi.mock("@/lib/animation", () => ({ queueAnimation: vi.fn() }));
vi.mock("@/lib/conversation-history", () => ({
  toTutorHistory: vi.fn(() => []),
}));

const request = () =>
  new Request("http://localhost/api/lesson/respond", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lessonId: "lesson-owned",
      message: "Explain derivatives intuitively",
      teachingMode: "lecture",
      explanationStyle: "intuitive",
    }),
  });

describe("lesson response route ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          lessonMessage: { create: db.createTutorMessage },
          whiteboardEvent: { create: db.createWhiteboardEvent },
        }),
    );
    db.findMessages.mockResolvedValue([]);
    db.createMessage.mockResolvedValue({
      id: "student-message-1",
      role: "STUDENT",
      content: "Explain derivatives intuitively",
      createdAt: new Date("2026-12-07T10:00:00.000Z"),
    });
    db.createTutorMessage.mockResolvedValue({
      id: "tutor-message-1",
      role: "TUTOR",
      content: "A derivative measures instantaneous change.",
      citations: [],
      createdAt: new Date("2026-12-07T10:00:01.000Z"),
    });
    vi.mocked(tutorRespond).mockResolvedValue({
      answer: "A derivative measures instantaneous change.",
      checkForUnderstanding: "What does the slope represent?",
      practiceTask: "Differentiate x squared.",
      whiteboardActions: [],
      citations: [],
    } as never);
  });

  it("returns 404 for a missing lesson before reading or writing messages", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Lesson not found" });
    expect(db.findLesson).toHaveBeenCalledWith({
      where: { id: "lesson-owned", userId: "owner-1" },
      select: { id: true },
    });
    expect(db.findMessages).not.toHaveBeenCalled();
    expect(db.createMessage).not.toHaveBeenCalled();
    expect(tutorRespond).not.toHaveBeenCalled();
  });

  it("responds and persists both turns only after resolving the owned lesson", async () => {
    db.findLesson.mockResolvedValue({ id: "lesson-owned" });

    const response = await POST(request());

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.answer).toContain("derivative");
    expect(body.messages).toHaveLength(2);
    expect(
      body.messages.map((message: { role: string }) => message.role),
    ).toEqual(["STUDENT", "TUTOR"]);
    expect(db.findLesson).toHaveBeenCalledWith({
      where: { id: "lesson-owned", userId: "owner-1" },
      select: { id: true },
    });
    expect(db.findMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lessonId: "lesson-owned", role: { in: ["STUDENT", "TUTOR"] } },
      }),
    );
    expect(db.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          lessonId: "lesson-owned",
          role: "STUDENT",
          content: "Explain derivatives intuitively",
        },
      }),
    );
    expect(db.transaction).toHaveBeenCalledOnce();
    expect(db.createTutorMessage).toHaveBeenCalledOnce();
    expect(tutorRespond).toHaveBeenCalledWith(
      expect.objectContaining({
        lessonId: "lesson-owned",
        message: "Explain derivatives intuitively",
      }),
    );
  });
});
