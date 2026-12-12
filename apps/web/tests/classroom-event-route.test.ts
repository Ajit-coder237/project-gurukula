import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { GET, POST } from "../app/api/classrooms/[sessionId]/events/route";

const db = vi.hoisted(() => ({
  findSession: vi.fn(),
  findParticipant: vi.fn(),
  findEvents: vi.fn(),
  findEvent: vi.fn(),
  createEvent: vi.fn(),
  incrementSequence: vi.fn(),
  findSessionById: vi.fn(),
  transaction: vi.fn(),
  lockSession: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    classroomSession: {
      findFirst: db.findSession,
      findUnique: db.findSessionById,
    },
    classroomParticipant: { findFirst: db.findParticipant },
    classroomEvent: { findMany: db.findEvents, findUnique: db.findEvent },
    $transaction: db.transaction,
  },
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));

const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const event = {
  id: "event-3",
  sessionId: "session-1",
  sequence: 3,
  commandId: "command-3",
  kind: "LEARNER_MESSAGE",
  actorParticipantId: "student-1",
  payload: { message: "Explain limits" },
  occurredAt: new Date("2026-12-08T10:00:00.000Z"),
};
const request = (
  body: unknown = {
    commandId: "command-3",
    kind: "LEARNER_MESSAGE",
    payload: { message: "Explain limits" },
  },
) =>
  new Request("http://localhost/api/classrooms/session-1/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify(body),
  });

describe("classroom event API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "student-1",
      name: "Learner",
    } as never);
    db.findSession.mockResolvedValue({ id: "session-1" });
    db.findParticipant.mockResolvedValue({
      userId: "student-1",
      role: "STUDENT",
    });
    db.findEvents.mockResolvedValue([event]);
    db.findEvent.mockResolvedValue(null);
    db.findSessionById.mockResolvedValue({ status: "LIVE" });
    db.lockSession.mockResolvedValue([{ id: "session-1" }]);
    db.incrementSequence.mockResolvedValue({ nextEventSequence: 3 });
    db.createEvent.mockResolvedValue(event);
    db.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          classroomEvent: { findUnique: db.findEvent, create: db.createEvent },
          classroomSession: {
            findUnique: db.findSessionById,
            update: db.incrementSequence,
          },
          $queryRaw: db.lockSession,
        }),
    );
  });

  it("replays events after an exclusive cursor with a bounded next cursor", async () => {
    db.findEvents.mockResolvedValue([
      event,
      { ...event, id: "event-4", sequence: 4 },
      { ...event, id: "event-5", sequence: 5 },
    ]);
    const response = await GET(
      new Request(
        "http://localhost/api/classrooms/session-1/events?after=2&limit=2",
      ),
      context,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.events).toHaveLength(2);
    expect(body.events[0]).toMatchObject({
      sequence: 3,
      commandId: "command-3",
    });
    expect(body.nextCursor).toEqual({
      sessionId: "session-1",
      afterSequence: 4,
    });
    expect(body.hasMore).toBe(true);
    expect(db.findEvents).toHaveBeenCalledWith({
      where: { sessionId: "session-1", sequence: { gt: 2 } },
      orderBy: { sequence: "asc" },
      take: 3,
    });
  });

  it("does not reveal event history to a non-member", async () => {
    db.findSession.mockResolvedValue(null);
    const response = await GET(
      new Request("http://localhost/api/classrooms/session-1/events"),
      context,
    );

    expect(response.status).toBe(404);
    expect(db.findEvents).not.toHaveBeenCalled();
  });

  it("rejects cross-origin commands before resolving authentication", async () => {
    const response = await POST(
      new Request("http://localhost/api/classrooms/session-1/events", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
        body: "{}",
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(getOrCreateCurrentUser).not.toHaveBeenCalled();
    expect(db.findParticipant).not.toHaveBeenCalled();
  });

  it("appends a student message with a server-assigned sequence", async () => {
    const response = await POST(request(), context);
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.duplicate).toBe(false);
    expect(body.event).toMatchObject({
      sessionId: "session-1",
      sequence: 3,
      commandId: "command-3",
      kind: "LEARNER_MESSAGE",
      actorParticipantId: "student-1",
    });
    expect(db.incrementSequence).toHaveBeenCalledWith({
      where: { id: "session-1" },
      data: { nextEventSequence: { increment: 1 } },
      select: { nextEventSequence: true },
    });
  });

  it("rejects event kinds outside the participant role allow-list", async () => {
    const response = await POST(
      request({
        commandId: "command-4",
        kind: "MODERATION_NOTICE",
        payload: { message: "I am the teacher" },
      }),
      context,
    );

    expect(response.status).toBe(403);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("rejects oversized event payloads before database writes", async () => {
    const response = await POST(
      request({
        commandId: "command-5",
        kind: "LEARNER_MESSAGE",
        payload: { message: "x".repeat(17 * 1024) },
      }),
      context,
    );

    expect(response.status).toBe(413);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("locks the session row before rejecting a new event after session end", async () => {
    db.findSessionById.mockResolvedValue({ status: "ENDED" });

    const response = await POST(
      request({
        commandId: "command-after-end",
        kind: "LEARNER_MESSAGE",
        payload: { message: "Too late" },
      }),
      context,
    );

    expect(response.status).toBe(409);
    expect(db.lockSession).toHaveBeenCalledOnce();
    expect(db.incrementSequence).not.toHaveBeenCalled();
  });

  it("returns the original event for a delayed idempotent retry after session end", async () => {
    const original = { ...event, kind: "LEARNER_MESSAGE" };
    db.findEvent.mockResolvedValue(original);
    db.findSessionById.mockResolvedValue({ status: "ENDED" });

    const response = await POST(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.duplicate).toBe(true);
    expect(body.event.sequence).toBe(3);
    expect(db.findSessionById).not.toHaveBeenCalled();
    expect(db.incrementSequence).not.toHaveBeenCalled();
  });

  it("accepts a concurrent retry when JSON object keys arrive in a different order", async () => {
    db.transaction.mockRejectedValue({ code: "P2002" });
    db.findEvent.mockResolvedValue({
      ...event,
      payload: { second: 2, first: 1 },
    });

    const response = await POST(
      request({
        commandId: "command-3",
        kind: "LEARNER_MESSAGE",
        payload: { first: 1, second: 2 },
      }),
      context,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.duplicate).toBe(true);
    expect(body.event.sequence).toBe(3);
  });

  it("rejects command ID reuse with a different payload", async () => {
    db.findEvent.mockResolvedValue({
      ...event,
      payload: { message: "Different command" },
    });

    const response = await POST(request(), context);

    expect(response.status).toBe(409);
    expect(db.incrementSequence).not.toHaveBeenCalled();
  });
});
