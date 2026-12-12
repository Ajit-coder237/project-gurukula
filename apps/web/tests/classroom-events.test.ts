import { describe, expect, it, vi } from "vitest";
import {
  appendClassroomEvent,
  ClassroomIdempotencyConflictError,
} from "../lib/classroom/events";

function transactionClient(existing: unknown = null) {
  const event = {
    id: "event-1",
    sessionId: "session-1",
    sequence: 1,
    commandId: "cmd-1",
    kind: "LEARNER_MESSAGE",
    actorParticipantId: "student-1",
    payload: { message: "Hello" },
    occurredAt: new Date("2026-12-08T10:00:00.000Z"),
  };
  return {
    event,
    tx: {
      classroomEvent: {
        findUnique: vi.fn().mockResolvedValue(existing),
        create: vi.fn().mockResolvedValue(event),
      },
      classroomSession: {
        update: vi.fn().mockResolvedValue({ nextEventSequence: 1 }),
      },
    },
  };
}

describe("appendClassroomEvent", () => {
  const input = {
    sessionId: "session-1",
    commandId: "cmd-1",
    kind: "LEARNER_MESSAGE" as const,
    actorParticipantId: "student-1",
    payload: { message: "Hello" },
  };

  it("allocates a server sequence and appends within the transaction", async () => {
    const { tx, event } = transactionClient();
    const result = await appendClassroomEvent(tx as never, input);

    expect(result).toEqual({ event, duplicate: false });
    expect(tx.classroomSession.update).toHaveBeenCalledWith({
      where: { id: "session-1" },
      data: { nextEventSequence: { increment: 1 } },
      select: { nextEventSequence: true },
    });
    expect(tx.classroomEvent.create).toHaveBeenCalledWith({
      data: {
        ...input,
        sequence: 1,
        payload: input.payload,
      },
    });
  });

  it("returns the original event for an identical retry without allocating another sequence", async () => {
    const { tx, event } = transactionClient({
      ...transactionClient().event,
      payload: { message: "Hello" },
    });
    const result = await appendClassroomEvent(tx as never, input);

    expect(result).toEqual({ event: { ...event }, duplicate: true });
    expect(tx.classroomSession.update).not.toHaveBeenCalled();
    expect(tx.classroomEvent.create).not.toHaveBeenCalled();
  });

  it("rejects reuse of a command ID with a different payload", async () => {
    const existing = { ...transactionClient().event, payload: { message: "Different" } };
    const { tx } = transactionClient(existing);

    await expect(appendClassroomEvent(tx as never, input)).rejects.toBeInstanceOf(
      ClassroomIdempotencyConflictError,
    );
    expect(tx.classroomSession.update).not.toHaveBeenCalled();
  });

  it("treats object key order as semantically irrelevant for idempotency", async () => {
    const existing = {
      ...transactionClient().event,
      payload: { second: 2, first: 1 },
    };
    const { tx } = transactionClient(existing);

    const result = await appendClassroomEvent(tx as never, {
      ...input,
      payload: { first: 1, second: 2 },
    });
    expect(result.duplicate).toBe(true);
  });
});
