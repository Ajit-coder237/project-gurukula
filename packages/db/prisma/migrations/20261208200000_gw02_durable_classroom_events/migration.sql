-- GW-02: durable, append-only classroom event stream.
CREATE TYPE "ClassroomEventKind" AS ENUM (
  'SESSION_CREATED',
  'PARTICIPANT_JOINED',
  'PARTICIPANT_LEFT',
  'SESSION_STARTED',
  'SESSION_PAUSED',
  'SESSION_RESUMED',
  'SESSION_ENDED',
  'SESSION_CANCELLED',
  'LEARNER_MESSAGE',
  'TEACHER_TURN',
  'WHITEBOARD_COMMAND',
  'CHECK_FOR_UNDERSTANDING',
  'ASSESSMENT_SUBMITTED',
  'MODERATION_NOTICE'
);

ALTER TABLE "ClassroomSession"
ADD COLUMN "nextEventSequence" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ClassroomEvent" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "commandId" TEXT NOT NULL,
  "kind" "ClassroomEventKind" NOT NULL,
  "actorParticipantId" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClassroomEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClassroomEvent_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "ClassroomSession"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ClassroomEvent_sequence_positive_check" CHECK ("sequence" > 0),
  CONSTRAINT "ClassroomEvent_command_id_nonempty_check" CHECK (length("commandId") BETWEEN 1 AND 128),
  CONSTRAINT "ClassroomEvent_payload_object_check" CHECK (jsonb_typeof("payload") = 'object')
);

CREATE UNIQUE INDEX "ClassroomEvent_sessionId_sequence_key"
  ON "ClassroomEvent"("sessionId", "sequence");
CREATE UNIQUE INDEX "ClassroomEvent_sessionId_commandId_key"
  ON "ClassroomEvent"("sessionId", "commandId");
CREATE INDEX "ClassroomEvent_sessionId_occurredAt_idx"
  ON "ClassroomEvent"("sessionId", "occurredAt");
