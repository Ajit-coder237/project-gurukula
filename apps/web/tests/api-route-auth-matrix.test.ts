import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST as createAnimation } from "../app/api/animation/route";
import { POST as createCourse } from "../app/api/courses/route";
import { POST as uploadMaterial } from "../app/api/courses/[courseId]/materials/route";
import { POST as respondToLesson } from "../app/api/lesson/respond/route";
import { POST as createQuiz } from "../app/api/quiz/route";
import { POST as retrieve } from "../app/api/retrieval/route";
import {
  GET as readWhiteboard,
  POST as writeWhiteboard,
} from "../app/api/whiteboard/route";

const db = vi.hoisted(() => ({
  findLesson: vi.fn(),
  findCourse: vi.fn(),
  createCourse: vi.fn(),
  findTopic: vi.fn(),
  createAnimation: vi.fn(),
  findWhiteboardEvents: vi.fn(),
  createWhiteboardEvent: vi.fn(),
}));

vi.mock("@tutoros/db/ingestion-jobs", () => ({ enqueueIngestionJob: vi.fn() }));
vi.mock("@tutoros/db/retrieval", () => ({ retrieveCourseContext: vi.fn() }));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    lesson: { findFirst: db.findLesson },
    course: { findFirst: db.findCourse, create: db.createCourse },
    topic: { findFirst: db.findTopic },
    animationJob: { create: db.createAnimation },
    whiteboardEvent: {
      findMany: db.findWhiteboardEvents,
      create: db.createWhiteboardEvent,
    },
  },
}));

vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

vi.mock("@/lib/validation", () => ({
  createCourseSchema: { parse: (value: unknown) => value },
  tutorMessageSchema: { parse: (value: unknown) => value },
}));

vi.mock("@/lib/tutorEngine", () => ({ tutorRespond: vi.fn() }));
vi.mock("@/lib/animation", () => import("../lib/animation"));
vi.mock("@/lib/ai-provider", () => import("../lib/ai-provider"));
vi.mock("@/lib/conversation-history", () => ({ toTutorHistory: vi.fn() }));
vi.mock("@/lib/tutor-response", () => ({
  TutorConfigurationError: class extends Error {},
  TutorOutputError: class extends Error {},
  TutorProviderError: class extends Error {},
  TutorRefusalError: class extends Error {},
  TutorTimeoutError: class extends Error {},
}));
vi.mock("@/lib/quiz-response", () => ({
  toStudentQuiz: (value: unknown) => value,
}));
vi.mock("@/lib/quiz-schema", () => ({
  generatedQuizSchema: {
    parse: (value: unknown) => value,
    safeParse: (value: unknown) => ({ success: true, data: value }),
  },
}));
vi.mock("@/lib/ingestion/embeddings", () => ({
  createQueryEmbedding: vi.fn(),
}));
vi.mock("@/lib/whiteboard/commands", () => ({
  whiteboardCommandSchema: {
    safeParse: (value: unknown) => ({ success: true, data: value }),
  },
}));
vi.mock("@/lib/ingestion/document-extractor", () => ({
  detectDocumentFormat: () => "pdf",
  DocumentIngestionError: class extends Error {},
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
}));
vi.mock("@/lib/ingestion/course-status", () => ({
  synchronizeCourseIngestionStatus: vi.fn(),
}));
vi.mock("@/lib/storage/private-object-store", () => ({
  getPrivateObjectStore: vi.fn(),
}));

function jsonRequest(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const animationRequest = (lessonId = "lesson-foreign") =>
  jsonRequest("http://localhost/api/animation", {
    lessonId,
    conceptType: "graphing_functions",
    spec: { title: "Slope", steps: ["Rise over run"], function: "linear" },
  });

const courseUploadRequest = () =>
  new Request("http://localhost/api/courses/course-foreign/materials", {
    method: "POST",
  });

const lessonRequest = () =>
  jsonRequest("http://localhost/api/lesson/respond", {
    lessonId: "lesson-foreign",
    message: "Please explain this concept",
    teachingMode: "lecture",
    explanationStyle: "simple",
  });

const quizRequest = () =>
  jsonRequest("http://localhost/api/quiz", {
    courseId: "course-foreign",
    title: "Practice",
  });

const retrievalRequest = () =>
  jsonRequest("http://localhost/api/retrieval", {
    courseId: "course-foreign",
    query: "Explain the central idea",
  });

const whiteboardWriteRequest = (lessonId = "lesson-foreign") =>
  jsonRequest("http://localhost/api/whiteboard", {
    lessonId,
    commandType: "write_text",
    payload: { text: "Private lesson note" },
    orderIndex: 0,
  });

const anonymousCases: Array<[string, () => Promise<Response>]> = [
  ["animation creation", () => createAnimation(animationRequest())],
  [
    "course creation",
    () =>
      createCourse(
        jsonRequest("http://localhost/api/courses", {
          title: "Calculus",
          level: "UNDERGRADUATE",
          learningGoal: "DEEP_UNDERSTANDING",
        }),
      ),
  ],
  [
    "course material upload",
    () =>
      uploadMaterial(courseUploadRequest(), {
        params: Promise.resolve({ courseId: "course-foreign" }),
      }),
  ],
  ["lesson response", () => respondToLesson(lessonRequest())],
  ["quiz generation", () => createQuiz(quizRequest())],
  ["course retrieval", () => retrieve(retrievalRequest())],
  [
    "whiteboard read",
    () =>
      readWhiteboard(
        new Request("http://localhost/api/whiteboard?lessonId=lesson-foreign"),
      ),
  ],
  ["whiteboard write", () => writeWhiteboard(whiteboardWriteRequest())],
];

describe("API route authentication and ownership matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
  });

  it.each(anonymousCases)(
    "rejects anonymous %s before database access",
    async (_name, invoke) => {
      vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

      const response = await invoke();

      expect(response.status).toBe(401);
      expect(db.findLesson).not.toHaveBeenCalled();
      expect(db.findCourse).not.toHaveBeenCalled();
      expect(db.createCourse).not.toHaveBeenCalled();
    },
  );

  it("does not create an animation job for another user's lesson", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await createAnimation(animationRequest());

    expect(response.status).toBe(404);
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-foreign", userId: "owner-1" },
      }),
    );
  });

  it("returns 404 for a missing lesson before creating an animation job", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await createAnimation(animationRequest("lesson-missing"));

    expect(response.status).toBe(404);
    expect(db.createAnimation).not.toHaveBeenCalled();
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-missing", userId: "owner-1" },
      }),
    );
  });

  it("does not accept a course upload for another user's course", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await uploadMaterial(courseUploadRequest(), {
      params: Promise.resolve({ courseId: "course-foreign" }),
    });

    expect(response.status).toBe(404);
    expect(db.findCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-foreign", userId: "owner-1" },
      }),
    );
  });

  it("does not read or persist a tutor conversation for another user's lesson", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await respondToLesson(lessonRequest());

    expect(response.status).toBe(404);
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-foreign", userId: "owner-1" },
      }),
    );
  });

  it("does not generate a quiz for another user's course", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await createQuiz(quizRequest());

    expect(response.status).toBe(404);
    expect(db.findCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-foreign", userId: "owner-1" },
      }),
    );
  });

  it("does not retrieve chunks from another user's course", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await retrieve(retrievalRequest());

    expect(response.status).toBe(404);
    expect(db.findCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-foreign", userId: "owner-1" },
      }),
    );
  });

  it("does not read whiteboard events for another user's lesson", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await readWhiteboard(
      new Request("http://localhost/api/whiteboard?lessonId=lesson-foreign"),
    );

    expect(response.status).toBe(404);
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-foreign", userId: "owner-1" },
      }),
    );
  });

  it("does not write whiteboard events for another user's lesson", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await writeWhiteboard(whiteboardWriteRequest());

    expect(response.status).toBe(404);
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-foreign", userId: "owner-1" },
      }),
    );
  });

  it("returns 404 for a missing lesson on whiteboard reads and writes", async () => {
    db.findLesson.mockResolvedValue(null);

    const readResponse = await readWhiteboard(
      new Request("http://localhost/api/whiteboard?lessonId=lesson-missing"),
    );
    const writeResponse = await writeWhiteboard(
      whiteboardWriteRequest("lesson-missing"),
    );

    expect(readResponse.status).toBe(404);
    expect(writeResponse.status).toBe(404);
    expect(db.findWhiteboardEvents).not.toHaveBeenCalled();
    expect(db.createWhiteboardEvent).not.toHaveBeenCalled();
  });

  it("derives course ownership from the authenticated session, not request JSON", async () => {
    db.createCourse.mockResolvedValue({ id: "course-created" });

    const response = await createCourse(
      jsonRequest("http://localhost/api/courses", {
        title: "Calculus",
        level: "UNDERGRADUATE",
        learningGoal: "DEEP_UNDERSTANDING",
        userId: "attacker-selected-user",
      }),
    );

    expect(response.status).toBe(201);
    expect(db.createCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: "owner-1" }),
      }),
    );
    expect(JSON.stringify(await response.json())).not.toContain(
      "attacker-selected-user",
    );
  });

  it("creates an animation job for the authenticated lesson owner", async () => {
    db.findLesson.mockResolvedValue({ id: "lesson-owned" });
    db.createAnimation.mockResolvedValue({ id: "job-1", status: "QUEUED" });
    vi.stubEnv("ANIMATION_SERVICE_TOKEN", "test-token");
    const worker = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 202 }));

    const response = await createAnimation(animationRequest("lesson-owned"));

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ jobId: "job-1", status: "QUEUED" });
    expect(worker).toHaveBeenCalledWith(
      "http://localhost:8001/jobs",
      expect.objectContaining({ method: "POST" }),
    );
    worker.mockRestore();
    vi.unstubAllEnvs();
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-owned", userId: "owner-1" },
      }),
    );
    expect(db.createAnimation).toHaveBeenCalledWith({
      data: expect.objectContaining({
        lessonId: "lesson-owned",
        conceptType: "graphing_functions",
        status: "QUEUED",
      }),
    });
  });

  it("returns whiteboard events to the authenticated lesson owner", async () => {
    const event = {
      id: "event-1",
      commandType: "write_text",
      payload: { text: "Owner-only note" },
      orderIndex: 0,
      createdAt: new Date("2026-12-07T00:00:00.000Z"),
    };
    db.findLesson.mockResolvedValue({ id: "lesson-owned" });
    db.findWhiteboardEvents.mockResolvedValue([event]);

    const response = await readWhiteboard(
      new Request("http://localhost/api/whiteboard?lessonId=lesson-owned"),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      events: [{ ...event, createdAt: event.createdAt.toISOString() }],
    });
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-owned", userId: "owner-1" },
      }),
    );
    expect(db.findWhiteboardEvents).toHaveBeenCalledWith(
      expect.objectContaining({ where: { lessonId: "lesson-owned" } }),
    );
  });

  it("persists a whiteboard event only after resolving the owned lesson", async () => {
    const event = {
      id: "event-2",
      lessonId: "lesson-owned",
      commandType: "write_text",
      payload: { text: "Private lesson note" },
      orderIndex: 0,
    };
    db.findLesson.mockResolvedValue({ id: "lesson-owned" });
    db.createWhiteboardEvent.mockResolvedValue(event);

    const response = await writeWhiteboard(
      whiteboardWriteRequest("lesson-owned"),
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ event });
    expect(db.findLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lesson-owned", userId: "owner-1" },
      }),
    );
    expect(db.createWhiteboardEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lessonId: "lesson-owned" }),
      }),
    );
  });

  it("returns 404 when a requested quiz topic is missing from the owned course", async () => {
    db.findCourse.mockResolvedValue({ id: "course-foreign" });
    db.findTopic.mockResolvedValue(null);

    const response = await createQuiz(
      jsonRequest("http://localhost/api/quiz", {
        courseId: "course-foreign",
        topicId: "topic-missing",
        title: "Practice",
      }),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Topic not found" });
    expect(db.findCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-foreign", userId: "owner-1" },
      }),
    );
    expect(db.findTopic).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "topic-missing", courseId: "course-foreign" },
      }),
    );
  });
});
