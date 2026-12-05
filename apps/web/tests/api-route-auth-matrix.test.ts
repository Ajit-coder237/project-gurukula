import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST as createAnimation } from "../app/api/animation/route";
import { POST as createCourse } from "../app/api/courses/route";
import { POST as uploadMaterial } from "../app/api/courses/[courseId]/materials/route";
import { POST as respondToLesson } from "../app/api/lesson/respond/route";
import { POST as createQuiz } from "../app/api/quiz/route";
import { POST as retrieve } from "../app/api/retrieval/route";
import { GET as readWhiteboard, POST as writeWhiteboard } from "../app/api/whiteboard/route";

const db = vi.hoisted(() => ({
  findLesson: vi.fn(),
  findCourse: vi.fn(),
  createCourse: vi.fn(),
}));

vi.mock("@tutoros/db/ingestion-jobs", () => ({ enqueueIngestionJob: vi.fn() }));
vi.mock("@tutoros/db/retrieval", () => ({ retrieveCourseContext: vi.fn() }));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    lesson: { findFirst: db.findLesson },
    course: { findFirst: db.findCourse, create: db.createCourse },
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
vi.mock("@/lib/conversation-history", () => ({ toTutorHistory: vi.fn() }));
vi.mock("@/lib/tutor-response", () => ({
  TutorConfigurationError: class extends Error {},
  TutorOutputError: class extends Error {},
  TutorProviderError: class extends Error {},
  TutorRefusalError: class extends Error {},
  TutorTimeoutError: class extends Error {},
}));
vi.mock("@/lib/quiz-response", () => ({ toStudentQuiz: (value: unknown) => value }));
vi.mock("@/lib/quiz-schema", () => ({
  generatedQuizSchema: { parse: (value: unknown) => value },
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

const animationRequest = () =>
  jsonRequest("http://localhost/api/animation", {
    lessonId: "lesson-foreign",
    conceptType: "diagram",
    prompt: "Draw a simple concept diagram",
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

const whiteboardWriteRequest = () =>
  jsonRequest("http://localhost/api/whiteboard", {
    lessonId: "lesson-foreign",
    commandType: "write_text",
    payload: { text: "Private lesson note" },
    orderIndex: 0,
  });

const anonymousCases: Array<[string, () => Promise<Response>]> = [
  ["animation creation", () => createAnimation(animationRequest())],
  ["course creation", () =>
    createCourse(jsonRequest("http://localhost/api/courses", {
      title: "Calculus",
      level: "UNDERGRADUATE",
      learningGoal: "DEEP_UNDERSTANDING",
    }))],
  ["course material upload", () =>
    uploadMaterial(courseUploadRequest(), {
      params: Promise.resolve({ courseId: "course-foreign" }),
    })],
  ["lesson response", () => respondToLesson(lessonRequest())],
  ["quiz generation", () => createQuiz(quizRequest())],
  ["course retrieval", () => retrieve(retrievalRequest())],
  ["whiteboard read", () =>
    readWhiteboard(new Request("http://localhost/api/whiteboard?lessonId=lesson-foreign"))],
  ["whiteboard write", () => writeWhiteboard(whiteboardWriteRequest())],
];

describe("API route authentication and ownership matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({ id: "owner-1" } as never);
  });

  it.each(anonymousCases)("rejects anonymous %s before database access", async (_name, invoke) => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await invoke();

    expect(response.status).toBe(401);
    expect(db.findLesson).not.toHaveBeenCalled();
    expect(db.findCourse).not.toHaveBeenCalled();
    expect(db.createCourse).not.toHaveBeenCalled();
  });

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
});
