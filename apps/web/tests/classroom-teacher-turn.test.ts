import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { tutorRespond } from "@/lib/tutorEngine";
import { POST } from "../app/api/classrooms/[sessionId]/teacher/turn/route";

const db = vi.hoisted(() => ({
  findSession: vi.fn(),
  findSessionById: vi.fn(),
  findLesson: vi.fn(),
  findTopic: vi.fn(),
  findParticipant: vi.fn(),
  createParticipant: vi.fn(),
  findEvent: vi.fn(),
  findEvents: vi.fn(),
  createEvent: vi.fn(),
  incrementSequence: vi.fn(),
  lockSession: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    classroomSession: {
      findFirst: db.findSession,
      findUnique: db.findSessionById,
    },
    classroomEvent: {
      findUnique: db.findEvent,
      findMany: db.findEvents,
    },
    lesson: { findFirst: db.findLesson },
    topic: { findFirst: db.findTopic },
    classroomParticipant: {
      findFirst: db.findParticipant,
      create: db.createParticipant,
    },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/tutorEngine", () => ({ tutorRespond: vi.fn() }));

const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const teacherAgentId = "teacher:session-1";
const input = {
  commandId: "c2c1c9c7-0d83-4ec8-b6c0-2fd28cc30c88",
  learnerCommandId: "f46ad9c0-8c63-4f4c-a2e1-1cb3d35e48f7",
  message: "Why does the derivative of x squared equal 2x?",
};
const learnerMessageEvent = {
  id: "learner-event-1",
  sessionId: "session-1",
  sequence: 3,
  commandId: input.learnerCommandId,
  kind: "LEARNER_MESSAGE",
  actorParticipantId: "student-1",
  occurredAt: new Date("2026-12-08T09:59:00.000Z"),
  payload: { message: input.message },
};
const existingTeacherEvent = {
  id: "teacher-event-1",
  sessionId: "session-1",
  sequence: 4,
  commandId: input.commandId,
  kind: "TEACHER_TURN",
  actorParticipantId: teacherAgentId,
  occurredAt: new Date("2026-12-08T10:00:00.000Z"),
  payload: {
    question: input.message,
    message: "Use the power rule.",
    checkForUnderstanding: "What is the exponent?",
    practiceTask: "Differentiate x cubed.",
    citations: [],
    agentKind: "TEACHER",
    whiteboardActionCount: 1,
  },
};
const boardEvent = {
  ...existingTeacherEvent,
  id: "board-event-1",
  sequence: 5,
  commandId: `${input.commandId}:wb:0`,
  kind: "WHITEBOARD_COMMAND",
  payload: {
    parentCommandId: input.commandId,
    orderIndex: 0,
    command: {
      version: 1,
      type: "show_formula",
      payload: { formula: "d(x²)/dx = 2x" },
    },
  },
};
const cfuEvent = {
  ...existingTeacherEvent,
  id: "cfu-event-1",
  sequence: 6,
  commandId: `${input.commandId}:cfu`,
  kind: "CHECK_FOR_UNDERSTANDING",
  payload: {
    parentCommandId: input.commandId,
    question: "What is the exponent?",
  },
};
const tutorResult = {
  answer: "The power rule says d(x^n)/dx = n x^(n-1), so d(x²)/dx = 2x.",
  checkForUnderstanding: "What is the exponent in x squared?",
  practiceTask: "Differentiate x cubed.",
  citations: [
    {
      chunkId: "chunk-1",
      materialId: "material-1",
      title: "Differentiation",
      snippet: "Power rule",
    },
  ],
  whiteboardActions: [
    {
      version: 1 as const,
      type: "show_formula" as const,
      payload: { formula: "d(x²)/dx = 2x" },
    },
  ],
};

function request(body: unknown = input) {
  return new Request("http://localhost/api/classrooms/session-1/teacher/turn", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}

describe("classroom AI teacher turn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let sequence = 0;
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "student-1",
      name: "Learner",
    } as never);
    db.findSession.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: "lesson-1",
      status: "LIVE",
      participants: [{ agentId: teacherAgentId }],
    });
    db.findSessionById.mockResolvedValue({ status: "LIVE" });
    db.findLesson.mockResolvedValue({
      teachingMode: "socratic",
      explanationStyle: "intuitive",
      topicId: "topic-1",
    });
    db.findTopic.mockResolvedValue({
      title: "Differentiation",
      learningObjectives: [
        "Explain a derivative as an instantaneous rate of change.",
        "Apply the power rule to polynomial functions.",
      ],
    });
    db.findParticipant.mockResolvedValue({ agentId: teacherAgentId });
    db.createParticipant.mockResolvedValue({ agentId: teacherAgentId });
    db.findEvent.mockImplementation(
      async ({
        where,
      }: {
        where: { sessionId_commandId: { commandId: string } };
      }) =>
        where.sessionId_commandId.commandId === input.learnerCommandId
          ? learnerMessageEvent
          : null,
    );
    db.findEvents.mockResolvedValue([
      {
        kind: "TEACHER_TURN",
        payload: {
          message: "A derivative is an instantaneous rate of change.",
        },
      },
      {
        kind: "LEARNER_MESSAGE",
        payload: { message: "What is a derivative?" },
      },
    ]);
    db.lockSession.mockResolvedValue([{ id: "session-1" }]);
    db.incrementSequence.mockImplementation(async () => ({
      nextEventSequence: ++sequence,
    }));
    db.createEvent.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: `event-${sequence}`,
        ...data,
        occurredAt: new Date("2026-12-08T10:00:00.000Z"),
      }),
    );
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          $queryRaw: db.lockSession,
          classroomEvent: {
            findUnique: db.findEvent,
            findMany: db.findEvents,
            create: db.createEvent,
          },
          classroomParticipant: {
            findFirst: db.findParticipant,
            create: db.createParticipant,
          },
          classroomSession: {
            findUnique: db.findSessionById,
            update: db.incrementSequence,
          },
        }),
    );
    vi.mocked(tutorRespond).mockResolvedValue(tutorResult);
  });

  it("rejects cross-origin requests before authentication", async () => {
    const response = await POST(
      new Request("http://localhost/api/classrooms/session-1/teacher/turn", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
        body: JSON.stringify(input),
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.findSession).not.toHaveBeenCalled();
  });

  it("requires an authenticated user", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(request(), context);

    expect(response.status).toBe(401);
    expect(db.findSession).not.toHaveBeenCalled();
  });

  it("rejects malformed commands and oversized messages", async () => {
    const invalidId = await POST(
      request({ ...input, commandId: "not-a-uuid" }),
      context,
    );
    const oversized = await POST(
      request({ ...input, message: "x".repeat(4_001) }),
      context,
    );

    expect(invalidId.status).toBe(400);
    expect(oversized.status).toBe(400);
    expect(db.findSession).not.toHaveBeenCalled();
  });

  it("does not reveal a classroom to a non-member", async () => {
    db.findSession.mockResolvedValue(null);

    const response = await POST(request(), context);

    expect(response.status).toBe(404);
    expect(tutorRespond).not.toHaveBeenCalled();
  });

  it("requires a live, lesson-linked classroom", async () => {
    db.findSession.mockResolvedValueOnce({
      id: "session-1",
      courseId: "course-1",
      lessonId: null,
      status: "SCHEDULED",
      participants: [{ agentId: teacherAgentId }],
    });
    const noLesson = await POST(request(), context);

    db.findSession.mockResolvedValueOnce({
      id: "session-1",
      courseId: "course-1",
      lessonId: "lesson-1",
      status: "PAUSED",
      participants: [{ agentId: teacherAgentId }],
    });
    const notLive = await POST(request(), context);

    expect(noLesson.status).toBe(409);
    expect(notLive.status).toBe(409);
    expect(tutorRespond).not.toHaveBeenCalled();
  });

  it("returns a previously committed turn and its child events without another model call", async () => {
    db.findEvent.mockResolvedValue(existingTeacherEvent);
    db.findEvents.mockResolvedValue([
      existingTeacherEvent,
      boardEvent,
      cfuEvent,
    ]);

    const response = await POST(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.duplicate).toBe(true);
    expect(body.event.eventId).toBe(existingTeacherEvent.id);
    expect(
      body.events.map((event: { eventId: string }) => event.eventId),
    ).toEqual([existingTeacherEvent.id, boardEvent.id, cfuEvent.id]);
    expect(tutorRespond).not.toHaveBeenCalled();
  });

  it("rejects reuse of a teacher command ID for a different question", async () => {
    db.findEvent.mockResolvedValue({
      ...existingTeacherEvent,
      payload: {
        ...existingTeacherEvent.payload,
        question: "A different question",
      },
    });

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    expect(tutorRespond).not.toHaveBeenCalled();
  });

  it("requires the learner message to be durably recorded by the same participant", async () => {
    db.findEvent.mockResolvedValue(null);

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    expect(tutorRespond).not.toHaveBeenCalled();
    expect(db.findEvents).not.toHaveBeenCalled();
  });

  it("bounds curriculum metadata before sending it to the tutor engine", async () => {
    db.findTopic.mockResolvedValue({
      title: "T".repeat(500),
      learningObjectives: Array.from(
        { length: 10 },
        (_, index) => `${index}:${"x".repeat(400)}`,
      ),
    });

    const response = await POST(request(), context);

    expect(response.status).toBe(201);
    const tutorInput = vi.mocked(tutorRespond).mock.calls[0][0];
    expect(tutorInput.topicTitle).toHaveLength(200);
    expect(tutorInput.learningObjectives).toHaveLength(8);
    expect(tutorInput.learningObjectives?.[0]).toHaveLength(300);
  });

  it("uses bounded classroom history and persists the teacher, whiteboard, and CFU events as the server agent", async () => {
    const response = await POST(request(), context);
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(tutorRespond).toHaveBeenCalledWith({
      lessonId: "lesson-1",
      message: input.message,
      teachingMode: "socratic",
      explanationStyle: "intuitive",
      topicTitle: "Differentiation",
      learningObjectives: [
        "Explain a derivative as an instantaneous rate of change.",
        "Apply the power rule to polynomial functions.",
      ],
      conversationHistory: [
        { role: "user", content: "What is a derivative?" },
        {
          role: "assistant",
          content: "A derivative is an instantaneous rate of change.",
        },
      ],
    });
    expect(db.findTopic).toHaveBeenCalledWith({
      where: { id: "topic-1", courseId: "course-1" },
      select: { title: true, learningObjectives: true },
    });
    expect(db.lockSession).toHaveBeenCalledOnce();
    expect(body.duplicate).toBe(false);
    expect(body.events.map((event: { kind: string }) => event.kind)).toEqual([
      "TEACHER_TURN",
      "WHITEBOARD_COMMAND",
      "CHECK_FOR_UNDERSTANDING",
    ]);
    expect(
      body.events.every(
        (event: { actorParticipantId: string }) =>
          event.actorParticipantId === teacherAgentId,
      ),
    ).toBe(true);
    expect(db.createEvent.mock.calls.map(([args]) => args.data.kind)).toEqual([
      "TEACHER_TURN",
      "WHITEBOARD_COMMAND",
      "CHECK_FOR_UNDERSTANDING",
    ]);
    expect(db.createEvent.mock.calls[0][0].data.payload).toMatchObject({
      question: input.message,
      message: tutorResult.answer,
      agentKind: "TEACHER",
      citations: tutorResult.citations,
    });
  });

  it("does not persist a generated answer if the classroom ends during inference", async () => {
    db.findSessionById.mockResolvedValue({ status: "ENDED" });

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("creates a server-owned teacher participant for a legacy live classroom", async () => {
    db.findSession.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: "lesson-1",
      status: "LIVE",
      participants: [],
    });
    db.findParticipant.mockResolvedValue(null);
    db.createParticipant.mockResolvedValue({ agentId: teacherAgentId });

    const response = await POST(request(), context);

    expect(response.status).toBe(201);
    expect(db.createParticipant).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sessionId: "session-1",
        agentId: expect.stringMatching(/^teacher:/),
        displayName: "Gurukula AI Teacher",
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
      }),
    });
    expect(db.createEvent.mock.calls[0][0].data).toMatchObject({
      kind: "PARTICIPANT_JOINED",
      payload: {
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
      },
    });
    expect(tutorRespond).toHaveBeenCalledOnce();
  });
});
