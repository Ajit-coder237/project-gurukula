import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";
import {
  appendClassroomEvent,
  areClassroomEventPayloadsEqual,
  ClassroomIdempotencyConflictError,
} from "../../../../../lib/classroom/events";
import { z } from "zod";

const cursorSchema = z.coerce.number().int().min(0).max(2_147_483_646);
const commandSchema = z
  .object({
    commandId: z.string().trim().min(1).max(128),
    kind: z.enum([
      "LEARNER_MESSAGE",
      "CHECK_FOR_UNDERSTANDING",
      "WHITEBOARD_COMMAND",
      "MODERATION_NOTICE",
    ]),
    payload: z.record(z.unknown()),
  })
  .strict();

const MAX_PAGE_SIZE = 100;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user)
    return Response.json({ error: "Authentication required" }, { status: 401 });

  const { sessionId } = await params;
  const membership = await prisma.classroomSession.findFirst({
    where: {
      id: sessionId,
      OR: [
        { hostUserId: user.id },
        { participants: { some: { userId: user.id, leftAt: null } } },
      ],
    },
    select: { id: true },
  });
  if (!membership)
    return Response.json({ error: "Classroom not found" }, { status: 404 });

  const url = new URL(request.url);
  const parsedCursor = cursorSchema.safeParse(
    url.searchParams.get("after") ?? "0",
  );
  const parsedLimit = z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .safeParse(url.searchParams.get("limit") ?? "100");
  if (!parsedCursor.success || !parsedLimit.success) {
    return Response.json(
      { error: "Invalid event cursor or page size" },
      { status: 400 },
    );
  }

  const rows = await prisma.classroomEvent.findMany({
    where: { sessionId, sequence: { gt: parsedCursor.data } },
    orderBy: { sequence: "asc" },
    take: parsedLimit.data + 1,
  });
  const hasMore = rows.length > parsedLimit.data;
  const events = (hasMore ? rows.slice(0, parsedLimit.data) : rows).map(
    (event) => ({
      contractVersion: 1 as const,
      eventId: event.id,
      sessionId: event.sessionId,
      sequence: event.sequence,
      commandId: event.commandId,
      kind: event.kind,
      actorParticipantId: event.actorParticipantId,
      occurredAt: event.occurredAt.toISOString(),
      payload: event.payload,
    }),
  );
  const lastSequence = events.at(-1)?.sequence ?? parsedCursor.data;

  return Response.json(
    {
      sessionId,
      events,
      nextCursor: { sessionId, afterSequence: lastSequence },
      hasMore,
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
  if (!user)
    return Response.json({ error: "Authentication required" }, { status: 401 });

  let input: z.infer<typeof commandSchema>;
  try {
    input = commandSchema.parse(await request.json());
  } catch {
    return Response.json(
      { error: "Invalid classroom event command" },
      { status: 400 },
    );
  }
  if (
    Buffer.byteLength(JSON.stringify(input.payload), "utf8") > MAX_PAYLOAD_BYTES
  ) {
    return Response.json(
      { error: "Classroom event payload exceeds 16 KiB" },
      { status: 413 },
    );
  }

  const { sessionId } = await params;
  const participant = await prisma.classroomParticipant.findFirst({
    where: { sessionId, userId: user.id, leftAt: null },
    select: { userId: true, role: true },
  });
  if (!participant) {
    return Response.json(
      { error: "Active classroom membership not found" },
      { status: 404 },
    );
  }

  const isHost = participant.role === "HOST";
  const allowed = isHost
    ? ["WHITEBOARD_COMMAND", "MODERATION_NOTICE"].includes(input.kind)
    : participant.role === "STUDENT" &&
      ["LEARNER_MESSAGE", "CHECK_FOR_UNDERSTANDING"].includes(input.kind);
  if (!allowed)
    return Response.json(
      { error: "Role cannot submit this event kind" },
      { status: 403 },
    );

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Acquire the session row lock before reading lifecycle state. The same
      // row is updated by appendClassroomEvent, so this establishes one
      // linearization point against host pause/end/cancel transitions without
      // making every concurrent writer fight a Serializable snapshot.
      await tx.$queryRaw`
        SELECT "id"
        FROM "ClassroomSession"
        WHERE "id" = ${sessionId}
        FOR UPDATE
      `;

      const command = {
        sessionId,
        commandId: input.commandId,
        kind: input.kind,
        actorParticipantId: user.id,
        payload: input.payload,
      };
      // Resolve a previously committed command before checking current
      // lifecycle state so a delayed retry remains idempotent after END.
      const existing = await tx.classroomEvent.findUnique({
        where: {
          sessionId_commandId: { sessionId, commandId: input.commandId },
        },
      });
      if (existing) return appendClassroomEvent(tx, command);

      const session = await tx.classroomSession.findUnique({
        where: { id: sessionId },
        select: { status: true },
      });
      if (!session || session.status !== "LIVE") return null;
      return appendClassroomEvent(tx, command);
    });

    if (!result)
      return Response.json(
        { error: "Classroom is not accepting events" },
        { status: 409 },
      );
    return Response.json(
      {
        event: {
          contractVersion: 1,
          eventId: result.event.id,
          sessionId: result.event.sessionId,
          sequence: result.event.sequence,
          commandId: result.event.commandId,
          kind: result.event.kind,
          actorParticipantId: result.event.actorParticipantId,
          occurredAt: result.event.occurredAt.toISOString(),
          payload: result.event.payload,
        },
        duplicate: result.duplicate,
      },
      {
        status: result.duplicate ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    if (error instanceof ClassroomIdempotencyConflictError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    ) {
      const existing = await prisma.classroomEvent.findUnique({
        where: {
          sessionId_commandId: { sessionId, commandId: input.commandId },
        },
      });
      if (
        existing &&
        existing.kind === input.kind &&
        existing.actorParticipantId === user.id &&
        areClassroomEventPayloadsEqual(existing.payload, input.payload)
      ) {
        return Response.json(
          {
            event: {
              contractVersion: 1,
              eventId: existing.id,
              sessionId: existing.sessionId,
              sequence: existing.sequence,
              commandId: existing.commandId,
              kind: existing.kind,
              actorParticipantId: existing.actorParticipantId,
              occurredAt: existing.occurredAt.toISOString(),
              payload: existing.payload,
            },
            duplicate: true,
          },
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }
      return Response.json(
        { error: "Command ID conflicts with an existing event" },
        { status: 409 },
      );
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2034"
    ) {
      return Response.json(
        {
          error:
            "Classroom changed while appending event; retry with the same command ID",
        },
        { status: 409 },
      );
    }
    throw error;
  }
}
