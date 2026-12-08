import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { hashClassroomSecret } from "../lib/classroom/security";
import { POST } from "../app/api/classrooms/[sessionId]/join/route";

const db = vi.hoisted(() => ({
  findSession: vi.fn(),
  updateSession: vi.fn(),
  findSessionById: vi.fn(),
  findParticipant: vi.fn(),
  createParticipant: vi.fn(),
  updateParticipant: vi.fn(),
  findExistingEvent: vi.fn(),
  incrementSequence: vi.fn(),
  createEvent: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: { $transaction: db.transaction },
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

const inviteToken = "a".repeat(43);
const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const request = (body: unknown = { inviteToken }) =>
  new Request("http://localhost/api/classrooms/session-1/join", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify(body),
  });

describe("classroom invitation join", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "student-1",
      name: "Learner One",
    } as never);
    db.findSession.mockResolvedValue({
      id: "session-1",
      hostUserId: "host-1",
    });
    db.updateSession.mockResolvedValue({ count: 1 });
    db.findParticipant.mockResolvedValue(null);
    db.findExistingEvent.mockResolvedValue(null);
    db.incrementSequence.mockResolvedValue({ lastEventSequence: 1 });
    db.createEvent.mockImplementation(async (args: any) => ({
      id: "event-1",
      ...args.data,
      occurredAt: args.data.occurredAt ?? new Date(),
    }));
    db.createParticipant.mockImplementation(async (args: any) => ({
      id: "participant-1",
      userId: args.data.userId,
      agentId: null,
      displayName: args.data.displayName,
      role: args.data.role,
      agentKind: null,
      joinedAt: new Date("2026-12-07T10:00:00.000Z"),
    }));
    db.updateParticipant.mockImplementation(async (args: any) => ({
      id: args.where.id,
      userId: "student-1",
      agentId: null,
      displayName: args.data.displayName,
      role: "STUDENT",
      agentKind: null,
      joinedAt: args.data.joinedAt ?? new Date("2026-12-07T09:00:00.000Z"),
    }));
    db.findSessionById.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: null,
      hostUserId: "host-1",
      title: "Calculus seminar",
      status: "LIVE",
      createdAt: new Date("2026-12-07T09:00:00.000Z"),
      startedAt: new Date("2026-12-07T09:30:00.000Z"),
      endedAt: null,
      _count: { participants: 2 },
    });
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomSession: {
            findFirst: db.findSession,
            updateMany: db.updateSession,
            findUnique: db.findSessionById,
            update: db.incrementSequence,
          },
          classroomParticipant: {
            findUnique: db.findParticipant,
            create: db.createParticipant,
            update: db.updateParticipant,
          },
          classroomEvent: {
            findUnique: db.findExistingEvent,
            create: db.createEvent,
          },
        }),
    );
  });

  it("rejects cross-origin invitations before resolving the user", async () => {
    const response = await POST(
      new Request("http://localhost/api/classrooms/session-1/join", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://attacker.example",
        },
        body: JSON.stringify({ inviteToken }),
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("requires authentication before checking an invitation", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(request(), context);

    expect(response.status).toBe(401);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("rejects malformed invitation secrets", async () => {
    const response = await POST(request({ inviteToken: "short" }), context);

    expect(response.status).toBe(400);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for invalid, expired, or terminal-session invitations", async () => {
    db.findSession.mockResolvedValue(null);

    const response = await POST(request(), context);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Classroom invitation is invalid or no longer active",
    });
    expect(db.updateSession).not.toHaveBeenCalled();
    expect(db.createParticipant).not.toHaveBeenCalled();
  });

  it("rechecks joinability atomically before creating an idempotent membership", async () => {
    db.updateSession.mockResolvedValue({ count: 1 });

    const response = await POST(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body.session.sessionId).toBe("session-1");
    expect(body.participant).toMatchObject({
      participantId: "student-1",
      displayName: "Learner One",
      role: "STUDENT",
    });
    expect(body.joinGrant).toMatchObject({
      sessionId: "session-1",
      participantId: "student-1",
      role: "STUDENT",
    });
    expect(body.joinGrant.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body).not.toHaveProperty("inviteToken");

    expect(db.findSession).toHaveBeenCalledWith({
      where: {
        id: "session-1",
        inviteTokenHash: hashClassroomSecret(inviteToken),
        inviteExpiresAt: { gt: expect.any(Date) },
        status: { in: ["SCHEDULED", "LIVE", "PAUSED"] },
      },
      select: { id: true, hostUserId: true },
    });
    expect(db.updateSession).toHaveBeenCalledWith({
      where: {
        id: "session-1",
        inviteTokenHash: hashClassroomSecret(inviteToken),
        inviteExpiresAt: { gt: expect.any(Date) },
        status: { in: ["SCHEDULED", "LIVE", "PAUSED"] },
      },
      data: { updatedAt: expect.any(Date) },
    });
    expect(db.findParticipant).toHaveBeenCalledWith({
      where: {
        sessionId_userId: { sessionId: "session-1", userId: "student-1" },
      },
      select: { id: true, leftAt: true },
    });
    expect(db.createParticipant).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sessionId: "session-1",
        userId: "student-1",
        role: "STUDENT",
        displayName: "Learner One",
        realtimeTokenHash: hashClassroomSecret(body.joinGrant.token),
      }),
    });
    expect(db.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sessionId: "session-1",
          actorParticipantRecordId: "participant-1",
          kind: "PARTICIPANT_JOINED",
        }),
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("refreshes an active membership without resetting its original join time", async () => {
    const originalJoinedAt = new Date("2026-12-07T08:00:00.000Z");
    db.findParticipant.mockResolvedValue({
      id: "participant-1",
      leftAt: null,
    });
    db.updateParticipant.mockResolvedValue({
      id: "participant-1",
      userId: "student-1",
      agentId: null,
      displayName: "Learner One",
      role: "STUDENT",
      agentKind: null,
      joinedAt: originalJoinedAt,
    });

    const response = await POST(request(), context);

    expect(response.status).toBe(200);
    expect(db.createParticipant).not.toHaveBeenCalled();
    expect(db.createEvent).not.toHaveBeenCalled();
    expect(db.updateParticipant).toHaveBeenCalledWith({
      where: { id: "participant-1" },
      data: expect.objectContaining({
        displayName: "Learner One",
        leftAt: null,
        realtimeTokenHash: expect.any(String),
        realtimeTokenExpiresAt: expect.any(Date),
      }),
    });
    expect(db.updateParticipant.mock.calls[0][0].data).not.toHaveProperty(
      "joinedAt",
    );
    expect((await response.json()).participant.joinedAt).toBe(
      originalJoinedAt.toISOString(),
    );
  });

  it("starts a new membership interval when a previously left learner rejoins", async () => {
    db.findParticipant.mockResolvedValue({
      id: "participant-1",
      leftAt: new Date("2026-12-07T08:00:00.000Z"),
    });

    const response = await POST(request(), context);

    expect(response.status).toBe(200);
    expect(db.createParticipant).not.toHaveBeenCalled();
    expect(db.updateParticipant.mock.calls[0][0]).toMatchObject({
      where: { id: "participant-1" },
      data: {
        joinedAt: expect.any(Date),
        leftAt: null,
      },
    });
  });

  it("rejects a race where the host ends the session before the join claim", async () => {
    db.updateSession.mockResolvedValue({ count: 0 });

    const response = await POST(request(), context);

    expect(response.status).toBe(404);
    expect(db.createParticipant).not.toHaveBeenCalled();
  });

  it("returns a retryable conflict on a serialization failure", async () => {
    db.transaction.mockRejectedValue({ code: "P2034" });

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Classroom changed while joining; please retry",
    });
  });
});
