import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { hashClassroomSecret } from "../lib/classroom/security";
import { POST } from "../app/api/classrooms/route";

const db = vi.hoisted(() => ({
  findCourse: vi.fn(),
  findLesson: vi.fn(),
  createSession: vi.fn(),
  transaction: vi.fn(),
  findEvent: vi.fn(),
  createEvent: vi.fn(),
  incrementSequence: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    course: { findFirst: db.findCourse },
    lesson: { findFirst: db.findLesson },
    classroomSession: { create: db.createSession },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

function request(
  body: unknown = {
    courseId: "course-owned",
    lessonId: "lesson-owned",
    title: "Calculus seminar",
  },
) {
  return new Request("http://localhost/api/classrooms", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify(body),
  });
}

describe("classroom session creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "host-1",
      name: "Course Host",
    } as never);
    db.findCourse.mockResolvedValue({ id: "course-owned" });
    db.findLesson.mockResolvedValue({ id: "lesson-owned" });
    db.findEvent.mockResolvedValue(null);
    db.incrementSequence.mockResolvedValue({ nextEventSequence: 1 });
    db.createEvent.mockResolvedValue({ id: "event-1" });
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomSession: {
            create: db.createSession,
            update: db.incrementSequence,
          },
          classroomEvent: { findUnique: db.findEvent, create: db.createEvent },
        }),
    );
    db.createSession.mockImplementation(async (args: any) => ({
      id: "session-1",
      courseId: args.data.courseId,
      hostUserId: args.data.hostUserId,
      lessonId: args.data.lessonId,
      title: args.data.title,
      status: "SCHEDULED",
      createdAt: new Date("2026-12-07T10:00:00.000Z"),
      startedAt: null,
      endedAt: null,
      _count: { participants: 2 },
    }));
  });

  it("rejects cross-origin requests before resolving the user", async () => {
    const response = await POST(
      new Request("http://localhost/api/classrooms", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://attacker.example",
        },
        body: JSON.stringify({ courseId: "course-owned", title: "Attack" }),
      }),
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.findCourse).not.toHaveBeenCalled();
    expect(db.createSession).not.toHaveBeenCalled();
  });

  it("requires authentication before querying course data", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(db.findCourse).not.toHaveBeenCalled();
    expect(db.createSession).not.toHaveBeenCalled();
  });

  it("rejects client-supplied ownership or participant roles", async () => {
    const response = await POST(
      request({
        courseId: "course-owned",
        title: "Calculus seminar",
        hostUserId: "attacker",
        role: "HOST",
      }),
    );

    expect(response.status).toBe(400);
    expect(db.findCourse).not.toHaveBeenCalled();
    expect(db.createSession).not.toHaveBeenCalled();
  });

  it("requires the authenticated user to own the course", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Course not found" });
    expect(db.findCourse).toHaveBeenCalledWith({
      where: { id: "course-owned", userId: "host-1" },
      select: { id: true },
    });
    expect(db.findLesson).not.toHaveBeenCalled();
    expect(db.createSession).not.toHaveBeenCalled();
  });

  it("requires an optional lesson to belong to the same owned course", async () => {
    db.findLesson.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Lesson not found" });
    expect(db.findLesson).toHaveBeenCalledWith({
      where: {
        id: "lesson-owned",
        courseId: "course-owned",
        userId: "host-1",
      },
      select: { id: true },
    });
    expect(db.createSession).not.toHaveBeenCalled();
  });

  it("creates a scheduled session, host membership, and hashed credentials", async () => {
    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body.session).toMatchObject({
      contractVersion: 1,
      sessionId: "session-1",
      courseId: "course-owned",
      lessonId: "lesson-owned",
      hostParticipantId: "host-1",
      status: "SCHEDULED",
      participantCount: 2,
    });
    expect(body.inviteToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.joinGrant).toMatchObject({
      sessionId: "session-1",
      participantId: "host-1",
      role: "HOST",
    });
    expect(body.joinGrant.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const createArgs = db.createSession.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      courseId: "course-owned",
      hostUserId: "host-1",
      lessonId: "lesson-owned",
      title: "Calculus seminar",
      status: "SCHEDULED",
      inviteTokenHash: hashClassroomSecret(body.inviteToken),
      participants: {
        create: expect.arrayContaining([
          expect.objectContaining({
            userId: "host-1",
            displayName: "Course Host",
            role: "HOST",
            realtimeTokenHash: hashClassroomSecret(body.joinGrant.token),
          }),
          expect.objectContaining({
            agentId: expect.stringMatching(/^teacher:/),
            displayName: "Gurukula AI Teacher",
            role: "TEACHER_AGENT",
            agentKind: "TEACHER",
          }),
        ]),
      },
    });
    expect(createArgs.data.inviteTokenHash).not.toBe(body.inviteToken);
    expect(createArgs.data.participants.create).toHaveLength(2);
    const host = createArgs.data.participants.create.find(
      (participant: { role: string }) => participant.role === "HOST",
    );
    expect(host.realtimeTokenHash).not.toBe(body.joinGrant.token);
    expect(db.createEvent.mock.calls.map(([args]) => args.data.kind)).toEqual([
      "SESSION_CREATED",
      "PARTICIPANT_JOINED",
      "PARTICIPANT_JOINED",
    ]);
    expect(db.createEvent.mock.calls[2][0].data).toMatchObject({
      actorParticipantId: expect.stringMatching(/^teacher:/),
      payload: {
        displayName: "Gurukula AI Teacher",
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
      },
    });
  });
});
