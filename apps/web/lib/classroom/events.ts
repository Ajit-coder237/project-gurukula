import { randomUUID } from "node:crypto";
import type { ClassroomEventKind, Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";

type EventKind = ClassroomEventKind;

type AppendEventInput = {
  sessionId: string;
  actorParticipantRecordId: string;
  kind: EventKind;
  payload: Prisma.InputJsonValue;
  idempotencyKey?: string;
  occurredAt?: Date;
};

/**
 * Must run inside the caller's transaction. Updating the parent session row
 * serializes sequence allocation for that session. A retry with the same
 * idempotency key returns the original event without consuming a sequence.
 */
export async function appendClassroomEvent(
  tx: Prisma.TransactionClient,
  input: AppendEventInput,
) {
  const idempotencyKey = input.idempotencyKey ?? randomUUID();
  const existing = await tx.classroomEvent.findUnique({
    where: {
      sessionId_idempotencyKey: {
        sessionId: input.sessionId,
        idempotencyKey,
      },
    },
    include: { actorParticipant: { select: { userId: true, agentId: true } } },
  });
  if (existing) {
    const conflict =
      existing.actorParticipantRecordId !== input.actorParticipantRecordId ||
      existing.kind !== input.kind ||
      !isDeepStrictEqual(existing.payload, input.payload);
    return { event: existing, duplicate: true, conflict };
  }

  const session = await tx.classroomSession.update({
    where: { id: input.sessionId },
    data: { lastEventSequence: { increment: 1 } },
    select: { lastEventSequence: true },
  });

  const event = await tx.classroomEvent.create({
    data: {
      sessionId: input.sessionId,
      sequence: session.lastEventSequence,
      idempotencyKey,
      actorParticipantRecordId: input.actorParticipantRecordId,
      kind: input.kind,
      payload: input.payload,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    },
    include: { actorParticipant: { select: { userId: true, agentId: true } } },
  });

  return { event, duplicate: false, conflict: false };
}
