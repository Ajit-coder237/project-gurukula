import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  createClassroomSessionSchema,
  type CreateClassroomSessionPayload,
} from "../../../lib/classroom/validation";
import {
  isSameOriginRequest,
  CLASSROOM_INVITE_TTL_MS,
  CLASSROOM_PARTICIPANT_TOKEN_TTL_MS,
  createClassroomSecret,
  hashClassroomSecret,
} from "../../../lib/classroom/security";
import { toClassroomSessionSummary } from "../../../lib/classroom/serializers";
import { ZodError } from "zod";
import { randomUUID } from "node:crypto";
import { appendClassroomEvent } from "../../../lib/classroom/events";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      { error: "Cross-origin request rejected" },
      { status: 403 },
    );
  }

  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  let payload: CreateClassroomSessionPayload;
  try {
    payload = createClassroomSessionSchema.parse(await request.json());
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ZodError
            ? (error.issues[0]?.message ?? "Invalid classroom request")
            : "Invalid JSON request body",
      },
      { status: 400 },
    );
  }

  const course = await prisma.course.findFirst({
    where: { id: payload.courseId, userId: user.id },
    select: { id: true },
  });
  if (!course) {
    return Response.json({ error: "Course not found" }, { status: 404 });
  }

  if (payload.lessonId) {
    const lesson = await prisma.lesson.findFirst({
      where: {
        id: payload.lessonId,
        courseId: course.id,
        userId: user.id,
      },
      select: { id: true },
    });
    if (!lesson) {
      return Response.json({ error: "Lesson not found" }, { status: 404 });
    }
  }

  const now = new Date();
  const inviteToken = createClassroomSecret();
  const hostRealtimeToken = createClassroomSecret();
  const teacherAgentId = `teacher:${randomUUID()}`;
  const inviteExpiresAt = new Date(now.getTime() + CLASSROOM_INVITE_TTL_MS);
  const hostTokenExpiresAt = new Date(
    now.getTime() + CLASSROOM_PARTICIPANT_TOKEN_TTL_MS,
  );

  const session = await prisma.$transaction(async (tx) => {
    const created = await tx.classroomSession.create({
      data: {
        courseId: course.id,
        hostUserId: user.id,
        lessonId: payload.lessonId ?? null,
        title: payload.title,
        status: "SCHEDULED",
        inviteTokenHash: hashClassroomSecret(inviteToken),
        inviteExpiresAt,
        participants: {
          create: [
            {
              userId: user.id,
              displayName: user.name?.trim() || "Host",
              role: "HOST",
              realtimeTokenHash: hashClassroomSecret(hostRealtimeToken),
              realtimeTokenExpiresAt: hostTokenExpiresAt,
            },
            {
              agentId: teacherAgentId,
              displayName: "Gurukula AI Teacher",
              role: "TEACHER_AGENT",
              agentKind: "TEACHER",
            },
          ],
        },
      },
      include: {
        _count: {
          select: { participants: { where: { leftAt: null } } },
        },
      },
    });

    await appendClassroomEvent(tx, {
      sessionId: created.id,
      commandId: randomUUID(),
      kind: "SESSION_CREATED",
      actorParticipantId: user.id,
      payload: { title: created.title, courseId: created.courseId },
    });
    await appendClassroomEvent(tx, {
      sessionId: created.id,
      commandId: randomUUID(),
      kind: "PARTICIPANT_JOINED",
      actorParticipantId: user.id,
      payload: {
        participantId: user.id,
        displayName: user.name?.trim() || "Host",
        role: "HOST",
        joinedAt: now.toISOString(),
      },
    });
    await appendClassroomEvent(tx, {
      sessionId: created.id,
      commandId: randomUUID(),
      kind: "PARTICIPANT_JOINED",
      actorParticipantId: teacherAgentId,
      payload: {
        participantId: teacherAgentId,
        displayName: "Gurukula AI Teacher",
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
        joinedAt: now.toISOString(),
      },
    });
    return created;
  });

  return Response.json(
    {
      session: toClassroomSessionSummary(session),
      inviteToken,
      inviteExpiresAt: inviteExpiresAt.toISOString(),
      joinGrant: {
        sessionId: session.id,
        participantId: user.id,
        role: "HOST",
        token: hostRealtimeToken,
        expiresAt: hostTokenExpiresAt.toISOString(),
      },
    },
    {
      status: 201,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
