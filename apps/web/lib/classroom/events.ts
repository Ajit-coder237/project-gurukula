import type { Prisma } from "@prisma/client";
import type { ClassroomEventKind } from "@tutoros/types";

export class ClassroomIdempotencyConflictError extends Error {
  constructor() {
    super("The command ID was already used for a different classroom event.");
    this.name = "ClassroomIdempotencyConflictError";
  }
}

export interface AppendClassroomEventInput {
  sessionId: string;
  commandId: string;
  kind: ClassroomEventKind;
  actorParticipantId: string;
  payload: Record<string, unknown>;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function areClassroomEventPayloadsEqual(
  left: unknown,
  right: unknown,
): boolean {
  return stableJson(left) === stableJson(right);
}

/**
 * Append one event inside the caller's transaction. Incrementing the session
 * counter takes a row-level write lock, making sequence allocation atomic.
 * The unique session/command constraint is the final concurrency-safe
 * idempotency guard; a collision aborts the whole transaction (including the
 * counter increment).
 */
export async function appendClassroomEvent(
  tx: Prisma.TransactionClient,
  input: AppendClassroomEventInput,
) {
  const existing = await tx.classroomEvent.findUnique({
    where: {
      sessionId_commandId: {
        sessionId: input.sessionId,
        commandId: input.commandId,
      },
    },
  });

  if (existing) {
    if (
      existing.kind !== input.kind ||
      existing.actorParticipantId !== input.actorParticipantId ||
      stableJson(existing.payload) !== stableJson(input.payload)
    ) {
      throw new ClassroomIdempotencyConflictError();
    }
    return { event: existing, duplicate: true };
  }

  const session = await tx.classroomSession.update({
    where: { id: input.sessionId },
    data: { nextEventSequence: { increment: 1 } },
    select: { nextEventSequence: true },
  });

  const event = await tx.classroomEvent.create({
    data: {
      sessionId: input.sessionId,
      sequence: session.nextEventSequence,
      commandId: input.commandId,
      kind: input.kind,
      actorParticipantId: input.actorParticipantId,
      payload: input.payload as Prisma.InputJsonValue,
    },
  });

  return { event, duplicate: false };
}
