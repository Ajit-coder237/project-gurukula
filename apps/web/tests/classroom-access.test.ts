import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { GET } from "../app/api/classrooms/[sessionId]/route";
import { POST as leave } from "../app/api/classrooms/[sessionId]/leave/route";

const db = vi.hoisted(() => ({
  findSession: vi.fn(),
  findSessionById: vi.fn(),
  updateParticipant: vi.fn(),
  findParticipant: vi.fn(),
  findExistingEvent: vi.fn(),
  incrementSequence: vi.fn(),
  createEvent: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    classroomSession: {
      findFirst: db.findSession,
      findUnique: db.findSessionById,
    },
    classroomParticipant: { updateMany: db.updateParticipant },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

const context = { params: Promise.resolve({ sessionId: "session-1" }) };

describe("classroom participant access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "student-1",
      name: "Learner One",
    } as never);
    db.findSession.mockResolvedValue(null);
    db.findSessionById.mockResolvedValue({
      id: "session-1",
      hostUserId: "host-1",
      status: "LIVE",
    });
    db.updateParticipant.mockResolvedValue({ count: 1 });
    db.findParticipant.mockResolvedValue({ id: "participant-1" });
    db.findExistingEvent.mockResolvedValue(null);
    db.incrementSequence.mockResolvedValue({ lastEventSequence: 1 });
    db.createEvent.mockImplementation(async (args: any) => ({
      id: "event-1",
      sessionId: args.data.sessionId,
      sequence: args.data.sequence,
      idempotencyKey: args.data.idempotencyKey,
      actorParticipantRecordId: args.data.actorParticipantRecordId,
      kind: args.data.kind,
      payload: args.data.payload,
      occurredAt: args.data.occurredAt ?? new Date(),
    }));
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomParticipant: {
            findFirst: db.findParticipant,
            updateMany: db.updateParticipant,
          },
          classroomSession: { update: db.incrementSequence },
          classroomEvent: {
            findUnique: db.findExistingEvent,
            create: db.createEvent,
          },
        }),
    );
  });

  it("requires authentication before reading a session", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await GET(new Request("http://localhost"), context);

    expect(response.status).toBe(401);
    expect(db.findSession).not.toHaveBeenCalled();
  });

  it("does not disclose a session to a non-participant", async () => {
    const response = await GET(new Request("http://localhost"), context);

    expect(response.status).toBe(404);
    expect(db.findSession).toHaveBeenCalledWith({
      where: {
        id: "session-1",
        OR: [
          { hostUserId: "student-1" },
          {
            participants: {
              some: { userId: "student-1", leftAt: null },
            },
          },
        ],
      },
      include: expect.objectContaining({
        participants: expect.objectContaining({
          where: { leftAt: null },
        }),
      }),
    });
  });

  it("returns the session and active roster to an authenticated member", async () => {
    db.findSession.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: null,
      hostUserId: "host-1",
      title: "Calculus seminar",
      status: "LIVE",
      createdAt: new Date("2026-12-07T09:00:00.000Z"),
      startedAt: new Date("2026-12-07T09:30:00.000Z"),
      endedAt: null,
      participants: [
        {
          userId: "host-1",
          agentId: null,
          displayName: "Host",
          role: "HOST",
          agentKind: null,
          joinedAt: new Date("2026-12-07T09:00:00.000Z"),
        },
        {
          userId: "student-1",
          agentId: null,
          displayName: "Learner One",
          role: "STUDENT",
          agentKind: null,
          joinedAt: new Date("2026-12-07T09:40:00.000Z"),
        },
      ],
      _count: { participants: 2 },
    });

    const response = await GET(new Request("http://localhost"), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.session).toMatchObject({
      sessionId: "session-1",
      hostParticipantId: "host-1",
      status: "LIVE",
      participantCount: 2,
    });
    expect(body.participants).toEqual([
      expect.objectContaining({ participantId: "host-1", role: "HOST" }),
      expect.objectContaining({ participantId: "student-1", role: "STUDENT" }),
    ]);
    expect(JSON.stringify(body)).not.toContain("realtimeTokenHash");
  });

  it("requires authentication before looking up a leave request", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await leave(
      new Request("http://localhost/api/classrooms/session-1/leave", {
        method: "POST",
        headers: { Origin: "http://localhost" },
      }),
      context,
    );

    expect(response.status).toBe(401);
    expect(db.findSessionById).not.toHaveBeenCalled();
    expect(db.updateParticipant).not.toHaveBeenCalled();
  });

  it("rejects cross-origin leave requests before resolving the user", async () => {
    const response = await leave(
      new Request("http://localhost/api/classrooms/session-1/leave", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.findSessionById).not.toHaveBeenCalled();
    expect(db.updateParticipant).not.toHaveBeenCalled();
  });

  it("does not allow a host to leave an active session without ending it", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "host-1",
      name: "Host",
    } as never);

    const response = await leave(
      new Request("http://localhost", {
        method: "POST",
        headers: { Origin: "http://localhost" },
      }),
      context,
    );

    expect(response.status).toBe(409);
    expect(db.updateParticipant).not.toHaveBeenCalled();
  });

  it("records a student leaving and revokes the participant credential", async () => {
    const response = await leave(
      new Request("http://localhost", {
        method: "POST",
        headers: { Origin: "http://localhost" },
      }),
      context,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.sessionId).toBe("session-1");
    expect(body.leftAt).toEqual(expect.any(String));
    expect(db.updateParticipant).toHaveBeenCalledWith({
      where: {
        id: "participant-1",
        leftAt: null,
      },
      data: {
        leftAt: expect.any(Date),
        realtimeTokenHash: null,
        realtimeTokenExpiresAt: null,
      },
    });
    expect(db.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sessionId: "session-1",
          actorParticipantRecordId: "participant-1",
          kind: "PARTICIPANT_LEFT",
        }),
      }),
    );
  });

  it("returns 404 when the user is not an active participant", async () => {
    db.updateParticipant.mockResolvedValue({ count: 0 });

    const response = await leave(
      new Request("http://localhost", {
        method: "POST",
        headers: { Origin: "http://localhost" },
      }),
      context,
    );

    expect(response.status).toBe(404);
  });
});
