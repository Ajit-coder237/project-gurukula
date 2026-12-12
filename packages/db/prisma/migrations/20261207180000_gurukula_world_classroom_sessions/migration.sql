-- CreateEnum
CREATE TYPE "ClassroomSessionStatus" AS ENUM ('SCHEDULED', 'LIVE', 'PAUSED', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ClassroomParticipantRole" AS ENUM ('HOST', 'TEACHER_AGENT', 'STUDENT', 'ASSISTANT_AGENT');

-- CreateEnum
CREATE TYPE "ClassroomAgentKind" AS ENUM ('TEACHER', 'TEACHING_ASSISTANT', 'VISUAL_DEMONSTRATOR', 'ASSESSMENT', 'MENTOR', 'MODERATOR');

-- CreateTable
CREATE TABLE "ClassroomSession" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "hostUserId" TEXT NOT NULL,
    "lessonId" TEXT,
    "title" TEXT NOT NULL,
    "status" "ClassroomSessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "inviteTokenHash" TEXT,
    "inviteExpiresAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassroomSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassroomParticipant" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT,
    "agentId" TEXT,
    "displayName" TEXT NOT NULL,
    "role" "ClassroomParticipantRole" NOT NULL,
    "agentKind" "ClassroomAgentKind",
    "realtimeTokenHash" TEXT,
    "realtimeTokenExpiresAt" TIMESTAMP(3),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "ClassroomParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClassroomSession_inviteTokenHash_key" ON "ClassroomSession"("inviteTokenHash");

-- CreateIndex
CREATE INDEX "ClassroomSession_hostUserId_status_createdAt_idx" ON "ClassroomSession"("hostUserId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClassroomSession_courseId_status_createdAt_idx" ON "ClassroomSession"("courseId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClassroomParticipant_realtimeTokenHash_key" ON "ClassroomParticipant"("realtimeTokenHash");

-- CreateIndex
CREATE INDEX "ClassroomParticipant_sessionId_role_joinedAt_idx" ON "ClassroomParticipant"("sessionId", "role", "joinedAt");

-- CreateIndex
CREATE INDEX "ClassroomParticipant_userId_joinedAt_idx" ON "ClassroomParticipant"("userId", "joinedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClassroomParticipant_sessionId_userId_key" ON "ClassroomParticipant"("sessionId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClassroomParticipant_sessionId_agentId_key" ON "ClassroomParticipant"("sessionId", "agentId");

-- AddForeignKey
ALTER TABLE "ClassroomSession" ADD CONSTRAINT "ClassroomSession_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassroomSession" ADD CONSTRAINT "ClassroomSession_hostUserId_fkey" FOREIGN KEY ("hostUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassroomSession" ADD CONSTRAINT "ClassroomSession_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassroomParticipant" ADD CONSTRAINT "ClassroomParticipant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassroomSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassroomParticipant" ADD CONSTRAINT "ClassroomParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Keep the invitation credential and its expiry in sync.
ALTER TABLE "ClassroomSession"
ADD CONSTRAINT "ClassroomSession_invite_token_pair_check"
CHECK (
  ("inviteTokenHash" IS NULL AND "inviteExpiresAt" IS NULL)
  OR ("inviteTokenHash" IS NOT NULL AND "inviteExpiresAt" IS NOT NULL)
);

-- A session's timestamps must agree with its lifecycle state.
ALTER TABLE "ClassroomSession"
ADD CONSTRAINT "ClassroomSession_lifecycle_timestamps_check"
CHECK (
  ("status" = 'SCHEDULED' AND "startedAt" IS NULL AND "endedAt" IS NULL)
  OR ("status" IN ('LIVE', 'PAUSED') AND "startedAt" IS NOT NULL AND "endedAt" IS NULL)
  OR ("status" = 'ENDED' AND "startedAt" IS NOT NULL AND "endedAt" IS NOT NULL)
  OR ("status" = 'CANCELLED' AND "endedAt" IS NOT NULL)
);

-- A participant is either a human user or a server-created agent, never both.
ALTER TABLE "ClassroomParticipant"
ADD CONSTRAINT "ClassroomParticipant_identity_role_check"
CHECK (
  (
    "userId" IS NOT NULL
    AND "agentId" IS NULL
    AND "agentKind" IS NULL
    AND "role" IN ('HOST', 'STUDENT')
  )
  OR (
    "userId" IS NULL
    AND "agentId" IS NOT NULL
    AND "agentKind" IS NOT NULL
    AND "role" IN ('TEACHER_AGENT', 'ASSISTANT_AGENT')
  )
);

ALTER TABLE "ClassroomParticipant"
ADD CONSTRAINT "ClassroomParticipant_realtime_token_pair_check"
CHECK (
  ("realtimeTokenHash" IS NULL AND "realtimeTokenExpiresAt" IS NULL)
  OR ("realtimeTokenHash" IS NOT NULL AND "realtimeTokenExpiresAt" IS NOT NULL)
);

-- Exactly one host participant is allowed per session.
CREATE UNIQUE INDEX "ClassroomParticipant_one_host_per_session_idx"
ON "ClassroomParticipant"("sessionId")
WHERE "role" = 'HOST';
