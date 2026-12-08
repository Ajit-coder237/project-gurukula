import type { ClassroomEvent, ClassroomParticipant } from "@prisma/client";

type EventWithActor = ClassroomEvent & {
  actorParticipant: Pick<ClassroomParticipant, "userId" | "agentId">;
};

export function toClassroomEvent(event: EventWithActor) {
  const actorParticipantId =
    event.actorParticipant.userId ?? event.actorParticipant.agentId;
  if (!actorParticipantId) {
    throw new Error("Classroom event actor is missing its server identity.");
  }

  return {
    contractVersion: 1 as const,
    eventId: event.id,
    sessionId: event.sessionId,
    sequence: event.sequence,
    kind: event.kind,
    actorParticipantId,
    occurredAt: event.occurredAt.toISOString(),
    payload: event.payload,
  };
}
