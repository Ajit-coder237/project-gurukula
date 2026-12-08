/** Stable, framework-independent contracts for Gurukula World classrooms. */
import type { JsonObject, SourceCitation, WhiteboardCommand } from "./index";

export const CLASSROOM_CONTRACT_VERSION = 1 as const;

export type ClassroomSessionStatus =
  "SCHEDULED" | "LIVE" | "PAUSED" | "ENDED" | "CANCELLED";

export type ClassroomLifecycleAction =
  "START" | "PAUSE" | "RESUME" | "END" | "CANCEL";

export interface CreateClassroomSessionInput {
  courseId: string;
  lessonId?: string;
  title: string;
}

export interface JoinClassroomSessionInput {
  inviteToken: string;
}

export type ClassroomParticipantRole =
  "HOST" | "TEACHER_AGENT" | "STUDENT" | "ASSISTANT_AGENT";

export type ClassroomAgentKind =
  | "TEACHER"
  | "TEACHING_ASSISTANT"
  | "VISUAL_DEMONSTRATOR"
  | "ASSESSMENT"
  | "MENTOR"
  | "MODERATOR";

export type ClassroomEventKind =
  | "SESSION_CREATED"
  | "PARTICIPANT_JOINED"
  | "PARTICIPANT_LEFT"
  | "SESSION_STARTED"
  | "SESSION_PAUSED"
  | "SESSION_RESUMED"
  | "SESSION_ENDED"
  | "SESSION_CANCELLED"
  | "LEARNER_MESSAGE"
  | "TEACHER_TURN"
  | "WHITEBOARD_COMMAND"
  | "CHECK_FOR_UNDERSTANDING"
  | "ASSESSMENT_SUBMITTED"
  | "MODERATION_NOTICE";

export interface ClassroomParticipant {
  /** Stable application user ID or server-issued agent ID; never a client-supplied identity claim. */
  participantId: string;
  displayName: string;
  role: ClassroomParticipantRole;
  agentKind?: ClassroomAgentKind;
  joinedAt: string;
}

export interface ClassroomSessionSummary {
  contractVersion: typeof CLASSROOM_CONTRACT_VERSION;
  sessionId: string;
  courseId: string;
  lessonId?: string;
  title: string;
  status: ClassroomSessionStatus;
  hostParticipantId: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  participantCount: number;
}

export interface ClassroomSessionDetail {
  session: ClassroomSessionSummary;
  participants: ClassroomParticipant[];
}

export type ClassroomEventCommand =
  | {
      contractVersion: typeof CLASSROOM_CONTRACT_VERSION;
      commandId: string;
      kind: "LEARNER_MESSAGE";
      payload: { message: string };
    }
  | {
      contractVersion: typeof CLASSROOM_CONTRACT_VERSION;
      commandId: string;
      kind: "WHITEBOARD_COMMAND";
      payload: { command: WhiteboardCommand };
    };

export interface ClassroomEvent<TPayload = JsonObject> {
  contractVersion: typeof CLASSROOM_CONTRACT_VERSION;
  eventId: string;
  sessionId: string;
  /** Monotonically increasing within a session; assigned by the server. */
  sequence: number;
  kind: ClassroomEventKind;
  /** Stable user ID or server-issued agent ID, matching the participant roster contract. */
  actorParticipantId: string;
  occurredAt: string;
  payload: TPayload;
}

export interface ClassroomEventPage {
  sessionId: string;
  events: ClassroomEvent[];
  /** Pass unchanged as afterSequence to retrieve the next page. */
  nextCursor: number;
  hasMore: boolean;
  latestSequence: number;
  caughtUp: boolean;
}

export interface ClassroomJoinGrant {
  sessionId: string;
  participantId: string;
  role: ClassroomParticipantRole;
  /** Short-lived server-issued credential; do not persist in URLs or logs. */
  token: string;
  expiresAt: string;
}

export interface ClassroomCursor {
  sessionId: string;
  afterSequence: number;
}

export interface ClassroomLearnerMessagePayload {
  message: string;
  /** Optional client-generated UUID used only for retry deduplication. */
  clientMessageId?: string;
}

export interface ClassroomTeacherTurnPayload {
  message: string;
  citations: SourceCitation[];
  whiteboardActions: WhiteboardCommand[];
  agentKind: "TEACHER" | "TEACHING_ASSISTANT";
}

export interface ClassroomPresenceSnapshot {
  sessionId: string;
  participants: ClassroomParticipant[];
  generatedAt: string;
  /** Presence is ephemeral and must not be used as attendance evidence. */
  expiresAt: string;
}

export interface ClassroomCommandEnvelope<TPayload = JsonObject> {
  contractVersion: typeof CLASSROOM_CONTRACT_VERSION;
  commandId: string;
  sessionId: string;
  expectedSequence?: number;
  payload: TPayload;
}
