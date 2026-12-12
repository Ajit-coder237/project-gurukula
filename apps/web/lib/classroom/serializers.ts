import type {
  ClassroomAgentKind,
  ClassroomParticipant,
  ClassroomParticipantRole,
  ClassroomSessionStatus,
  ClassroomSessionSummary,
} from "@tutoros/types";

type SessionRecord = {
  id: string;
  courseId: string;
  lessonId: string | null;
  hostUserId: string;
  title: string;
  status: ClassroomSessionStatus;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  _count: { participants: number };
};

type ParticipantRecord = {
  userId: string | null;
  agentId: string | null;
  displayName: string;
  role: ClassroomParticipantRole;
  agentKind: ClassroomAgentKind | null;
  joinedAt: Date;
};

export function toClassroomSessionSummary(
  session: SessionRecord,
): ClassroomSessionSummary {
  return {
    contractVersion: 1,
    sessionId: session.id,
    courseId: session.courseId,
    ...(session.lessonId ? { lessonId: session.lessonId } : {}),
    title: session.title,
    status: session.status,
    hostParticipantId: session.hostUserId,
    createdAt: session.createdAt.toISOString(),
    ...(session.startedAt
      ? { startedAt: session.startedAt.toISOString() }
      : {}),
    ...(session.endedAt ? { endedAt: session.endedAt.toISOString() } : {}),
    participantCount: session._count.participants,
  };
}

export function toClassroomParticipant(
  participant: ParticipantRecord,
): ClassroomParticipant {
  const participantId = participant.userId ?? participant.agentId;
  if (!participantId) {
    throw new Error("Classroom participant is missing its server identity.");
  }

  return {
    participantId,
    displayName: participant.displayName,
    role: participant.role,
    ...(participant.agentKind ? { agentKind: participant.agentKind } : {}),
    joinedAt: participant.joinedAt.toISOString(),
  };
}
