import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { getClassroomLifecycleTransition } from "../lib/classroom/lifecycle";
import { POST } from "../app/api/classrooms/[sessionId]/lifecycle/route";

const db = vi.hoisted(() => ({
  findSession: vi.fn(),
  updateSession: vi.fn(),
  updateParticipants: vi.fn(),
  findSessionById: vi.fn(),
  findHostParticipant: vi.fn(),
  findExistingEvent: vi.fn(),
  incrementSequence: vi.fn(),
  createEvent: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    classroomSession: { findFirst: db.findSession },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const request = (action: string) =>
  new Request("http://localhost/api/classrooms/session-1/lifecycle", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify({ action }),
  });

describe("classroom lifecycle transition policy", () => {
  const now = new Date("2026-12-07T10:00:00.000Z");

  it("allows only the defined forward transitions", () => {
    expect(getClassroomLifecycleTransition("SCHEDULED", "START", now)).toEqual({
      status: "LIVE",
      startedAt: now,
    });
    expect(getClassroomLifecycleTransition("LIVE", "PAUSE", now)).toEqual({
      status: "PAUSED",
    });
    expect(getClassroomLifecycleTransition("PAUSED", "RESUME", now)).toEqual({
      status: "LIVE",
    });
    expect(getClassroomLifecycleTransition("LIVE", "END", now)).toEqual({
      status: "ENDED",
      endedAt: now,
    });
    expect(getClassroomLifecycleTransition("PAUSED", "END", now)).toEqual({
      status: "ENDED",
      endedAt: now,
    });
    expect(getClassroomLifecycleTransition("SCHEDULED", "CANCEL", now)).toEqual(
      {
        status: "CANCELLED",
        endedAt: now,
      },
    );
  });

  it("rejects illegal transitions and terminal-state reopening", () => {
    expect(
      getClassroomLifecycleTransition("SCHEDULED", "PAUSE", now),
    ).toBeNull();
    expect(getClassroomLifecycleTransition("SCHEDULED", "END", now)).toBeNull();
    expect(getClassroomLifecycleTransition("LIVE", "START", now)).toBeNull();
    expect(getClassroomLifecycleTransition("ENDED", "RESUME", now)).toBeNull();
    expect(
      getClassroomLifecycleTransition("CANCELLED", "START", now),
    ).toBeNull();
  });
});

describe("classroom lifecycle API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "host-1",
      name: "Host",
    } as never);
    db.findSession.mockResolvedValue({ id: "session-1", status: "LIVE" });
    db.updateSession.mockResolvedValue({ count: 1 });
    db.updateParticipants.mockResolvedValue({ count: 2 });
    db.findHostParticipant.mockResolvedValue({ id: "host-participant-1" });
    db.findExistingEvent.mockResolvedValue(null);
    db.incrementSequence.mockResolvedValue({ lastEventSequence: 1 });
    db.createEvent.mockImplementation(async (args: any) => ({
      id: "event-1",
      ...args.data,
      occurredAt: args.data.occurredAt ?? new Date(),
    }));
    db.findSessionById.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: null,
      hostUserId: "host-1",
      title: "Calculus seminar",
      status: "ENDED",
      createdAt: new Date("2026-12-07T09:00:00.000Z"),
      startedAt: new Date("2026-12-07T09:30:00.000Z"),
      endedAt: new Date("2026-12-07T10:00:00.000Z"),
      _count: { participants: 2 },
    });
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomSession: {
            updateMany: db.updateSession,
            findUnique: db.findSessionById,
            update: db.incrementSequence,
          },
          classroomParticipant: {
            updateMany: db.updateParticipants,
            findFirst: db.findHostParticipant,
          },
          classroomEvent: {
            findUnique: db.findExistingEvent,
            create: db.createEvent,
          },
        }),
    );
  });

  it("rejects cross-origin lifecycle changes before resolving the user", async () => {
    const response = await POST(
      new Request("http://localhost/api/classrooms/session-1/lifecycle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://attacker.example",
        },
        body: JSON.stringify({ action: "END" }),
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.findSession).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("requires authentication", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(request("END"), context);

    expect(response.status).toBe(401);
    expect(db.findSession).not.toHaveBeenCalled();
  });

  it("allows only the host to change lifecycle state", async () => {
    db.findSession.mockResolvedValue(null);

    const response = await POST(request("END"), context);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Classroom not found" });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("rejects an illegal state transition without writing", async () => {
    db.findSession.mockResolvedValue({ id: "session-1", status: "SCHEDULED" });

    const response = await POST(request("PAUSE"), context);

    expect(response.status).toBe(409);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("does not change lifecycle state when the host participant record is missing", async () => {
    db.findHostParticipant.mockResolvedValue(null);

    const response = await POST(request("END"), context);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Classroom state changed; refresh and retry",
    });
    expect(db.updateSession).not.toHaveBeenCalled();
    expect(db.updateParticipants).not.toHaveBeenCalled();
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("ends a live session atomically and revokes invitation/realtime credentials", async () => {
    const response = await POST(request("END"), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.session).toMatchObject({
      sessionId: "session-1",
      status: "ENDED",
    });
    expect(db.findSession).toHaveBeenCalledWith({
      where: { id: "session-1", hostUserId: "host-1" },
      select: { id: true, status: true },
    });
    expect(db.updateSession).toHaveBeenCalledWith({
      where: { id: "session-1", hostUserId: "host-1", status: "LIVE" },
      data: expect.objectContaining({
        status: "ENDED",
        endedAt: expect.any(Date),
        inviteTokenHash: null,
        inviteExpiresAt: null,
      }),
    });
    expect(db.updateParticipants).toHaveBeenCalledWith({
      where: { sessionId: "session-1" },
      data: {
        realtimeTokenHash: null,
        realtimeTokenExpiresAt: null,
      },
    });
    expect(db.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sessionId: "session-1",
          actorParticipantRecordId: "host-participant-1",
          kind: "SESSION_ENDED",
        }),
      }),
    );
  });

  it("starts a scheduled session without revoking its invitation", async () => {
    db.findSession.mockResolvedValue({ id: "session-1", status: "SCHEDULED" });
    db.findSessionById.mockResolvedValue({
      id: "session-1",
      courseId: "course-1",
      lessonId: null,
      hostUserId: "host-1",
      title: "Calculus seminar",
      status: "LIVE",
      createdAt: new Date("2026-12-07T09:00:00.000Z"),
      startedAt: new Date("2026-12-07T10:00:00.000Z"),
      endedAt: null,
      _count: { participants: 1 },
    });

    const response = await POST(request("START"), context);

    expect(response.status).toBe(200);
    expect(db.updateSession).toHaveBeenCalledWith({
      where: { id: "session-1", hostUserId: "host-1", status: "SCHEDULED" },
      data: expect.objectContaining({
        status: "LIVE",
        startedAt: expect.any(Date),
      }),
    });
    expect(db.updateParticipants).not.toHaveBeenCalled();
    expect(db.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "SESSION_STARTED",
          actorParticipantRecordId: "host-participant-1",
        }),
      }),
    );
  });

  it("returns 409 if another lifecycle command wins the race", async () => {
    db.updateSession.mockResolvedValue({ count: 0 });

    const response = await POST(request("END"), context);

    expect(response.status).toBe(409);
    expect(db.updateParticipants).not.toHaveBeenCalled();
  });
});
