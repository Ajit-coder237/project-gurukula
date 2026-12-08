-- Durable, ordered instructional events for Gurukula World.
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
ADD COLUMN "lastEventSequence" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "ClassroomSession"
ADD CONSTRAINT "ClassroomSession_lastEventSequence_nonnegative_check"
CHECK ("lastEventSequence" >= 0);

CREATE UNIQUE INDEX "ClassroomParticipant_sessionId_id_key"
ON "ClassroomParticipant"("sessionId", "id");

CREATE TABLE "ClassroomEvent" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "actorParticipantRecordId" TEXT NOT NULL,
  "kind" "ClassroomEventKind" NOT NULL,
  "payload" JSONB NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClassroomEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClassroomEvent_sequence_positive_check" CHECK ("sequence" > 0),
  CONSTRAINT "ClassroomEvent_idempotency_key_length_check"
    CHECK (length("idempotencyKey") BETWEEN 1 AND 128)
);

CREATE UNIQUE INDEX "ClassroomEvent_sessionId_sequence_key"
ON "ClassroomEvent"("sessionId", "sequence");

CREATE UNIQUE INDEX "ClassroomEvent_sessionId_idempotencyKey_key"
ON "ClassroomEvent"("sessionId", "idempotencyKey");

CREATE INDEX "ClassroomEvent_sessionId_occurredAt_idx"
ON "ClassroomEvent"("sessionId", "occurredAt");

CREATE INDEX "ClassroomEvent_actorParticipantRecordId_occurredAt_idx"
ON "ClassroomEvent"("actorParticipantRecordId", "occurredAt");

ALTER TABLE "ClassroomEvent"
ADD CONSTRAINT "ClassroomEvent_sessionId_fkey"
FOREIGN KEY ("sessionId") REFERENCES "ClassroomSession"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClassroomEvent"
ADD CONSTRAINT "ClassroomEvent_actorParticipantRecordId_fkey"
FOREIGN KEY ("sessionId", "actorParticipantRecordId")
REFERENCES "ClassroomParticipant"("sessionId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;
