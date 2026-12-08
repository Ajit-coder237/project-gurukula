import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { GET, POST } from "../app/api/classrooms/[sessionId]/events/route";

const db = vi.hoisted(() => ({
  findMembership: vi.fn(),
  findEvents: vi.fn(),
  findParticipant: vi.fn(),
  findExistingEvent: vi.fn(),
  incrementSequence: vi.fn(),
  createEvent: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    classroomParticipant: { findFirst: db.findMembership },
    classroomEvent: { findMany: db.findEvents },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const commandId = "8d90f2c8-46f5-4d8a-bd91-82c7f6f0ac11";
const request = (body: unknown, origin = "http://localhost") =>
  new Request("http://localhost/api/classrooms/session-1/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
const learnerMessage = {
  contractVersion: 1,
  commandId,
  kind: "LEARNER_MESSAGE",
  payload: { message: "Why does the derivative become zero here?" },
};

describe("durable classroom event API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "student-1",
      name: "Learner",
    } as never);
    db.findMembership.mockResolvedValue({
      id: "participant-1",
      session: { lastEventSequence: 4 },
    });
    db.findParticipant.mockResolvedValue({
      id: "participant-1",
      role: "STUDENT",
      session: { status: "LIVE" },
    });
    db.findExistingEvent.mockResolvedValue(null);
    db.incrementSequence.mockResolvedValue({ lastEventSequence: 3 });
    db.createEvent.mockImplementation(async (args: any) => ({
      id: "event-3",
      ...args.data,
      occurredAt: args.data.occurredAt ?? new Date("2026-12-07T10:00:00.000Z"),
      actorParticipant: {
        userId:
          args.data.actorParticipantRecordId === "host-participant"
            ? "host-1"
            : "student-1",
        agentId: null,
      },
    }));
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomParticipant: { findFirst: db.findParticipant },
          classroomSession: { update: db.incrementSequence },
          classroomEvent: {
            findUnique: db.findExistingEvent,
            create: db.createEvent,
          },
        }),
    );
  });

  it("requires authentication for replay", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);
    const response = await GET(
      new Request("http://localhost/api/classrooms/session-1/events"),
      context,
    );
    expect(response.status).toBe(401);
    expect(db.findMembership).not.toHaveBeenCalled();
  });

  it("does not expose the timeline to a non-member", async () => {
    db.findMembership.mockResolvedValue(null);
    const response = await GET(
      new Request("http://localhost/api/classrooms/session-1/events"),
      context,
    );
    expect(response.status).toBe(404);
    expect(db.findEvents).not.toHaveBeenCalled();
  });

  it("rejects a cursor beyond the latest committed sequence", async () => {
    const response = await GET(
      new Request(
        "http://localhost/api/classrooms/session-1/events?afterSequence=5",
      ),
      context,
    );
    expect(response.status).toBe(400);
    expect(db.findEvents).not.toHaveBeenCalled();
  });

  it("replays a bounded ordered page after the supplied cursor", async () => {
    db.findEvents.mockResolvedValue([
      {
        id: "e2",
        sessionId: "session-1",
        sequence: 2,
        kind: "SESSION_STARTED",
        actorParticipantId: "host",
        occurredAt: new Date("2026-12-07T09:00:00Z"),
        payload: {},
        actorParticipant: { userId: "host-1", agentId: null },
      },
      {
        id: "e3",
        sessionId: "session-1",
        sequence: 3,
        kind: "LEARNER_MESSAGE",
        actorParticipantId: "participant-1",
        occurredAt: new Date("2026-12-07T09:01:00Z"),
        payload: { message: "Hi" },
        actorParticipant: { userId: "student-1", agentId: null },
      },
      {
        id: "e4",
        sessionId: "session-1",
        sequence: 4,
        kind: "LEARNER_MESSAGE",
        actorParticipantId: "participant-1",
        occurredAt: new Date("2026-12-07T09:02:00Z"),
        payload: { message: "Again" },
        actorParticipant: { userId: "student-1", agentId: null },
      },
    ]);
    const response = await GET(
      new Request(
        "http://localhost/api/classrooms/session-1/events?afterSequence=1&limit=2",
      ),
      context,
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(db.findEvents).toHaveBeenCalledWith({
      where: { sessionId: "session-1", sequence: { gt: 1 } },
      orderBy: { sequence: "asc" },
      take: 3,
      include: {
        actorParticipant: { select: { userId: true, agentId: true } },
      },
    });
    expect(
      body.events.map((event: { sequence: number }) => event.sequence),
    ).toEqual([2, 3]);
    expect(body.events[0]).toMatchObject({
      actorParticipantId: "host-1",
      contractVersion: 1,
    });
    expect(body.nextCursor).toBe(3);
    expect(body.hasMore).toBe(true);
    expect(body.latestSequence).toBe(4);
    expect(body.caughtUp).toBe(false);
  });

  it("requires authentication for event writes", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);
    const response = await POST(request(learnerMessage), context);
    expect(response.status).toBe(401);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("rejects cross-origin event writes before authentication", async () => {
    const response = await POST(
      request(learnerMessage, "https://attacker.example"),
      context,
    );
    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("appends a learner message with server identity and idempotency", async () => {
    const response = await POST(request(learnerMessage), context);
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.duplicate).toBe(false);
    expect(body.event).toMatchObject({
      contractVersion: 1,
      eventId: "event-3",
      sessionId: "session-1",
      sequence: 3,
      kind: "LEARNER_MESSAGE",
      actorParticipantId: "student-1",
      payload: learnerMessage.payload,
    });
    expect(db.incrementSequence).toHaveBeenCalledWith({
      where: { id: "session-1" },
      data: { lastEventSequence: { increment: 1 } },
      select: { lastEventSequence: true },
    });
    expect(db.createEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sessionId: "session-1",
        sequence: 3,
        idempotencyKey: commandId,
        actorParticipantRecordId: "participant-1",
        kind: "LEARNER_MESSAGE",
        payload: learnerMessage.payload,
      }),
      include: {
        actorParticipant: { select: { userId: true, agentId: true } },
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("returns the original event for a duplicate command without allocating another sequence", async () => {
    db.findExistingEvent.mockResolvedValue({
      id: "event-2",
      sessionId: "session-1",
      sequence: 2,
      kind: "LEARNER_MESSAGE",
      actorParticipantRecordId: "participant-1",
      occurredAt: new Date("2026-12-07T09:00:00Z"),
      payload: learnerMessage.payload,
      actorParticipant: { userId: "student-1", agentId: null },
    });
    const response = await POST(request(learnerMessage), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.duplicate).toBe(true);
    expect(body.event.sequence).toBe(2);
    expect(db.incrementSequence).not.toHaveBeenCalled();
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("rejects reusing a command ID with a different actor or payload", async () => {
    db.findExistingEvent.mockResolvedValue({
      id: "event-2",
      sessionId: "session-1",
      sequence: 2,
      idempotencyKey: commandId,
      actorParticipantRecordId: "participant-1",
      kind: "LEARNER_MESSAGE",
      occurredAt: new Date("2026-12-07T09:00:00Z"),
      payload: { message: "A different earlier message" },
      actorParticipant: { userId: "student-1", agentId: null },
    });
    const response = await POST(request(learnerMessage), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "commandId has already been used for a different event",
    });
    expect(db.incrementSequence).not.toHaveBeenCalled();
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("does not let another participant replay an event using its command ID", async () => {
    db.findExistingEvent.mockResolvedValue({
      id: "event-2",
      sessionId: "session-1",
      sequence: 2,
      idempotencyKey: commandId,
      actorParticipantRecordId: "different-participant",
      kind: "LEARNER_MESSAGE",
      occurredAt: new Date("2026-12-07T09:00:00Z"),
      payload: learnerMessage.payload,
      actorParticipant: { userId: "another-student", agentId: null },
    });
    const response = await POST(request(learnerMessage), context);
    expect(response.status).toBe(409);
    expect(db.incrementSequence).not.toHaveBeenCalled();
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("does not allow a student to mutate the shared whiteboard", async () => {
    const response = await POST(
      request({
        contractVersion: 1,
        commandId,
        kind: "WHITEBOARD_COMMAND",
        payload: {
          command: { type: "write_text", payload: { text: "Injected" } },
        },
      }),
      context,
    );
    expect(response.status).toBe(403);
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("rejects whiteboard commands that violate the shared interpreter contract", async () => {
    db.findParticipant.mockResolvedValue({
      id: "host-participant",
      userId: "host-1",
      role: "HOST",
      session: { status: "LIVE" },
    });
    const response = await POST(
      request({
        contractVersion: 1,
        commandId,
        kind: "WHITEBOARD_COMMAND",
        payload: {
          command: {
            version: 1,
            type: "draw_box",
            payload: { x: 80, y: 90, w: 50_000, h: 100 },
          },
        },
      }),
      context,
    );
    expect(response.status).toBe(400);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("rejects learner messages while the session is paused", async () => {
    db.findParticipant.mockResolvedValue({
      id: "participant-1",
      role: "STUDENT",
      session: { status: "PAUSED" },
    });
    const response = await POST(request(learnerMessage), context);
    expect(response.status).toBe(409);
    expect(db.createEvent).not.toHaveBeenCalled();
  });

  it("allows a host to issue validated whiteboard commands in a paused session", async () => {
    db.findParticipant.mockResolvedValue({
      id: "host-participant",
      userId: "host-1",
      role: "HOST",
      session: { status: "PAUSED" },
    });
    const response = await POST(
      request({
        contractVersion: 1,
        commandId,
        kind: "WHITEBOARD_COMMAND",
        payload: {
          command: {
            version: 1,
            type: "write_text",
            payload: { text: "Limit definition" },
          },
        },
      }),
      context,
    );
    expect(response.status).toBe(201);
    expect(db.createEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorParticipantRecordId: "host-participant",
        kind: "WHITEBOARD_COMMAND",
      }),
      include: {
        actorParticipant: { select: { userId: true, agentId: true } },
      },
    });
  });

  it("rejects malformed or oversized commands", async () => {
    const malformed = await POST(
      request({ ...learnerMessage, commandId: "not-a-uuid" }),
      context,
    );
    expect(malformed.status).toBe(400);
    const oversized = await POST(
      new Request("http://localhost/api/classrooms/session-1/events", {
        method: "POST",
        headers: { Origin: "http://localhost" },
        body: "x".repeat(25 * 1024),
      }),
      context,
    );
    expect(oversized.status).toBe(413);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("returns a retryable conflict on a serialization race", async () => {
    db.transaction.mockRejectedValue({ code: "P2034" });
    const response = await POST(request(learnerMessage), context);
    expect(response.status).toBe(409);
    expect(response.headers.get("Retry-After")).toBe("0");
  });
});
