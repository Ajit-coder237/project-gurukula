import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  classroomLifecycleSchema,
  type ClassroomLifecyclePayload,
} from "../../../../../lib/classroom/validation";
import { getClassroomLifecycleTransition } from "../../../../../lib/classroom/lifecycle";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";
import { toClassroomSessionSummary } from "../../../../../lib/classroom/serializers";
import { ZodError } from "zod";
import { randomUUID } from "node:crypto";
import { appendClassroomEvent } from "../../../../../lib/classroom/events";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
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

  let payload: ClassroomLifecyclePayload;
  try {
    payload = classroomLifecycleSchema.parse(await request.json());
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ZodError
            ? (error.issues[0]?.message ?? "Invalid lifecycle action")
            : "Invalid JSON request body",
      },
      { status: 400 },
    );
  }

  const { sessionId } = await params;
  const current = await prisma.classroomSession.findFirst({
    where: { id: sessionId, hostUserId: user.id },
    select: { id: true, status: true },
  });
  if (!current) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  const now = new Date();
  const transition = getClassroomLifecycleTransition(
    current.status,
    payload.action,
    now,
  );
  if (!transition) {
    return Response.json(
      {
        error: `Cannot ${payload.action.toLowerCase()} a classroom in ${current.status.toLowerCase()} state`,
      },
      { status: 409 },
    );
  }

  const isTerminal =
    transition.status === "ENDED" || transition.status === "CANCELLED";
  const data = {
    status: transition.status,
    ...(transition.startedAt ? { startedAt: transition.startedAt } : {}),
    ...(transition.endedAt ? { endedAt: transition.endedAt } : {}),
    ...(isTerminal ? { inviteTokenHash: null, inviteExpiresAt: null } : {}),
  };

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.classroomSession.updateMany({
      where: {
        id: current.id,
        hostUserId: user.id,
        status: current.status,
      },
      data,
    });
    if (result.count !== 1) return null;

    await appendClassroomEvent(tx, {
      sessionId: current.id,
      commandId: randomUUID(),
      kind: payload.action === "START" ? "SESSION_STARTED"
        : payload.action === "PAUSE" ? "SESSION_PAUSED"
        : payload.action === "RESUME" ? "SESSION_RESUMED"
        : payload.action === "CANCEL" ? "SESSION_CANCELLED" : "SESSION_ENDED",
      actorParticipantId: user.id,
      payload: { action: payload.action, previousStatus: current.status, status: transition.status },
    });

    if (isTerminal) {
      await tx.classroomParticipant.updateMany({
        where: { sessionId: current.id },
        data: {
          realtimeTokenHash: null,
          realtimeTokenExpiresAt: null,
        },
      });
    }

    return tx.classroomSession.findUnique({
      where: { id: current.id },
      include: {
        _count: {
          select: { participants: { where: { leftAt: null } } },
        },
      },
    });
  });

  if (!updated) {
    return Response.json(
      { error: "Classroom state changed; refresh and retry" },
      { status: 409 },
    );
  }

  return Response.json(
    { session: toClassroomSessionSummary(updated) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
