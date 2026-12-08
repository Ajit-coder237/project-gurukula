import { prisma } from "@tutoros/db/client";
import type { Prisma } from "@prisma/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { appendClassroomEvent } from "../../../../../lib/classroom/events";
import {
  classroomEventCommandSchema,
  classroomEventCursorSchema,
} from "../../../../../lib/classroom/event-validation";
import { toClassroomEvent } from "../../../../../lib/classroom/event-serializers";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";

const MAX_COMMAND_BYTES = 24 * 1024;

function isPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

async function readBoundedBody(request: Request): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_COMMAND_BYTES) {
      await reader.cancel();
      throw new RangeError("Classroom command is too large");
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { sessionId } = await params;
  const parsedCursor = classroomEventCursorSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams.entries()),
  );
  if (!parsedCursor.success) {
    return Response.json({ error: "Invalid event cursor" }, { status: 400 });
  }

  const membership = await prisma.classroomParticipant.findFirst({
    where: { sessionId, userId: user.id, leftAt: null },
    select: {
      id: true,
      session: { select: { lastEventSequence: true } },
    },
  });
  if (!membership) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  const { afterSequence, limit } = parsedCursor.data;
  if (afterSequence > membership.session.lastEventSequence) {
    return Response.json(
      { error: "Event cursor is ahead of the classroom timeline" },
      { status: 400 },
    );
  }
  const rows = await prisma.classroomEvent.findMany({
    where: { sessionId, sequence: { gt: afterSequence } },
    orderBy: { sequence: "asc" },
    take: limit + 1,
    include: { actorParticipant: { select: { userId: true, agentId: true } } },
  });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = page.at(-1)?.sequence ?? afterSequence;

  return Response.json(
    {
      sessionId,
      events: page.map(toClassroomEvent),
      nextCursor,
      hasMore,
      latestSequence: membership.session.lastEventSequence,
      caughtUp: nextCursor >= membership.session.lastEventSequence,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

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

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_COMMAND_BYTES) {
    return Response.json(
      { error: "Classroom command is too large" },
      { status: 413 },
    );
  }

  let rawBody: string;
  try {
    rawBody = await readBoundedBody(request);
  } catch (error) {
    if (error instanceof RangeError) {
      return Response.json({ error: error.message }, { status: 413 });
    }
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  let command: unknown;
  try {
    command = JSON.parse(rawBody);
  } catch {
    return Response.json(
      { error: "Invalid JSON request body" },
      { status: 400 },
    );
  }

  const parsed = classroomEventCommandSchema.safeParse(command);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid classroom command" },
      { status: 400 },
    );
  }

  const { sessionId } = await params;
  const input = parsed.data;

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const participant = await tx.classroomParticipant.findFirst({
          where: { sessionId, userId: user.id, leftAt: null },
          select: {
            id: true,
            role: true,
            session: { select: { status: true } },
          },
        });
        if (!participant) return { error: "NOT_FOUND" as const };

        if (input.kind === "LEARNER_MESSAGE") {
          if (participant.session.status !== "LIVE") {
            return { error: "SESSION_NOT_LIVE" as const };
          }
        } else if (
          participant.role !== "HOST" ||
          !["LIVE", "PAUSED"].includes(participant.session.status)
        ) {
          return { error: "FORBIDDEN_COMMAND" as const };
        }

        const event = await appendClassroomEvent(tx, {
          sessionId,
          actorParticipantRecordId: participant.id,
          kind: input.kind,
          idempotencyKey: input.commandId,
          payload: input.payload as Prisma.InputJsonValue,
        });
        return { event };
      },
      { isolationLevel: "Serializable" },
    );

    if ("error" in result) {
      if (result.error === "NOT_FOUND") {
        return Response.json({ error: "Classroom not found" }, { status: 404 });
      }
      if (result.error === "SESSION_NOT_LIVE") {
        return Response.json(
          { error: "Messages require a live classroom" },
          { status: 409 },
        );
      }
      return Response.json(
        {
          error:
            "Only the host can issue whiteboard commands in an active classroom",
        },
        { status: 403 },
      );
    }

    if (result.event.conflict) {
      return Response.json(
        { error: "commandId has already been used for a different event" },
        { status: 409 },
      );
    }

    return Response.json(
      {
        event: toClassroomEvent(result.event.event),
        duplicate: result.event.duplicate,
      },
      {
        status: result.event.duplicate ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    if (isPrismaCode(error, "P2034") || isPrismaCode(error, "P2002")) {
      return Response.json(
        {
          error:
            "Classroom changed or command raced another request; retry with the same commandId",
        },
        { status: 409, headers: { "Retry-After": "0" } },
      );
    }
    throw error;
  }
}
