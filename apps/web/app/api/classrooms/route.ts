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
import { appendClassroomEvent } from "../../../lib/classroom/events";
import { ZodError } from "zod";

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
          create: {
            userId: user.id,
            displayName: user.name?.trim() || "Host",
            role: "HOST",
            realtimeTokenHash: hashClassroomSecret(hostRealtimeToken),
            realtimeTokenExpiresAt: hostTokenExpiresAt,
          },
        },
      },
      include: {
        participants: { where: { leftAt: null } },
        _count: {
          select: { participants: { where: { leftAt: null } } },
        },
      },
    });
    const host = created.participants[0];
    if (!host) throw new Error("Classroom host participant was not created");
    await appendClassroomEvent(tx, {
      sessionId: created.id,
      actorParticipantRecordId: host.id,
      kind: "SESSION_CREATED",
      payload: { courseId: course.id, status: "SCHEDULED" },
      occurredAt: now,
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
