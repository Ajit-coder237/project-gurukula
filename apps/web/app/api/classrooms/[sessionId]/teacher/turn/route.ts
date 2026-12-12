import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ExplanationStyle, TeachingMode } from "@tutoros/types";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { tutorRespond } from "@/lib/tutorEngine";
import { toTutorHistory } from "../../../../../../lib/conversation-history";
import { isSameOriginRequest } from "../../../../../../lib/classroom/security";
import {
  appendClassroomEvent,
  ClassroomIdempotencyConflictError,
} from "../../../../../../lib/classroom/events";
import {
  TutorConfigurationError,
  TutorOutputError,
  TutorProviderError,
  TutorRefusalError,
  TutorTimeoutError,
} from "../../../../../../lib/tutor-response";

const requestSchema = z
  .object({
    commandId: z.string().uuid(),
    learnerCommandId: z.string().uuid(),
    message: z.string().trim().min(1).max(4_000),
  })
  .strict();

const teachingModes = [
  "lecture",
  "socratic",
  "problem_solving",
  "quiz",
  "revision",
  "exam_prep",
] as const satisfies readonly TeachingMode[];

const explanationStyles = [
  "simple",
  "standard_university",
  "exam_focused",
  "intuitive",
  "formal_proof",
] as const satisfies readonly ExplanationStyle[];

function serializeEvent(event: {
  id: string;
  sessionId: string;
  sequence: number;
  commandId: string;
  kind: string;
  actorParticipantId: string;
  occurredAt: Date;
  payload: unknown;
}) {
  return {
    contractVersion: 1 as const,
    eventId: event.id,
    sessionId: event.sessionId,
    sequence: event.sequence,
    commandId: event.commandId,
    kind: event.kind,
    actorParticipantId: event.actorParticipantId,
    occurredAt: event.occurredAt.toISOString(),
    payload: event.payload,
  };
}

function isMatchingLearnerMessage(
  event: { kind: string; actorParticipantId: string; payload: unknown },
  message: string,
  userId: string,
): boolean {
  if (
    event.kind !== "LEARNER_MESSAGE" ||
    event.actorParticipantId !== userId ||
    typeof event.payload !== "object" ||
    event.payload === null
  ) {
    return false;
  }
  return "message" in event.payload && event.payload.message === message;
}

function isSameTeacherCommand(
  event: { kind: string; actorParticipantId: string; payload: unknown },
  question: string,
  teacherAgentId: string,
): boolean {
  if (
    event.kind !== "TEACHER_TURN" ||
    event.actorParticipantId !== teacherAgentId ||
    typeof event.payload !== "object" ||
    event.payload === null
  ) {
    return false;
  }
  return "question" in event.payload && event.payload.question === question;
}

async function ensureTeacherAgent(sessionId: string): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id"
      FROM "ClassroomSession"
      WHERE "id" = ${sessionId}
      FOR UPDATE
    `;

    const current = await tx.classroomSession.findUnique({
      where: { id: sessionId },
      select: { status: true },
    });
    if (!current || current.status !== "LIVE") return null;

    const existing = await tx.classroomParticipant.findFirst({
      where: {
        sessionId,
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
        leftAt: null,
      },
      select: { agentId: true },
    });
    if (existing?.agentId) return existing.agentId;

    const agentId = `teacher:${randomUUID()}`;
    const joinedAt = new Date();
    await tx.classroomParticipant.create({
      data: {
        sessionId,
        agentId,
        displayName: "Gurukula AI Teacher",
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
        joinedAt,
      },
    });
    await appendClassroomEvent(tx, {
      sessionId,
      commandId: randomUUID(),
      kind: "PARTICIPANT_JOINED",
      actorParticipantId: agentId,
      payload: {
        participantId: agentId,
        displayName: "Gurukula AI Teacher",
        role: "TEACHER_AGENT",
        agentKind: "TEACHER",
        joinedAt: joinedAt.toISOString(),
      },
    });
    return agentId;
  });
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

  let input: z.infer<typeof requestSchema>;
  try {
    input = requestSchema.parse(await request.json());
  } catch {
    return Response.json(
      { error: "Invalid teacher turn request" },
      { status: 400 },
    );
  }

  const { sessionId } = await params;
  const session = await prisma.classroomSession.findFirst({
    where: {
      id: sessionId,
      OR: [
        { hostUserId: user.id },
        { participants: { some: { userId: user.id, leftAt: null } } },
      ],
    },
    select: {
      id: true,
      courseId: true,
      lessonId: true,
      status: true,
      participants: {
        where: {
          role: "TEACHER_AGENT",
          agentKind: "TEACHER",
          leftAt: null,
        },
        select: { agentId: true },
        take: 1,
      },
    },
  });

  if (!session) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  let teacherAgentId = session.participants[0]?.agentId;
  if (!teacherAgentId && session.status === "LIVE" && session.lessonId) {
    teacherAgentId = await ensureTeacherAgent(sessionId);
  }
  if (!teacherAgentId) {
    return Response.json(
      { error: "Classroom teacher agent is unavailable" },
      { status: session.status === "LIVE" ? 503 : 409 },
    );
  }

  // A committed retry is safe to return even if the host has since ended
  // the session. The original question is the idempotency payload.
  const existing = await prisma.classroomEvent.findUnique({
    where: {
      sessionId_commandId: { sessionId, commandId: input.commandId },
    },
  });
  if (existing) {
    if (!isSameTeacherCommand(existing, input.message, teacherAgentId)) {
      return Response.json(
        { error: "Command ID conflicts with an existing teacher turn" },
        { status: 409 },
      );
    }
    const relatedEvents = await prisma.classroomEvent.findMany({
      where: {
        sessionId,
        OR: [
          { commandId: input.commandId },
          { commandId: { startsWith: `${input.commandId}:` } },
        ],
      },
      orderBy: { sequence: "asc" },
    });
    const events = relatedEvents.length ? relatedEvents : [existing];
    return Response.json(
      {
        event: serializeEvent(existing),
        duplicate: true,
        events: events.map(serializeEvent),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (session.status !== "LIVE") {
    return Response.json({ error: "Classroom is not live" }, { status: 409 });
  }
  if (!session.lessonId) {
    return Response.json(
      {
        error:
          "Attach a lesson to this classroom before starting an AI teacher turn",
      },
      { status: 409 },
    );
  }

  const learnerMessageEvent = await prisma.classroomEvent.findUnique({
    where: {
      sessionId_commandId: {
        sessionId,
        commandId: input.learnerCommandId,
      },
    },
  });
  if (
    !learnerMessageEvent ||
    !isMatchingLearnerMessage(learnerMessageEvent, input.message, user.id)
  ) {
    return Response.json(
      { error: "Persist the learner message before requesting a teacher turn" },
      { status: 409 },
    );
  }

  const lesson = await prisma.lesson.findFirst({
    where: { id: session.lessonId, courseId: session.courseId },
    select: {
      teachingMode: true,
      explanationStyle: true,
      topicId: true,
    },
  });
  if (!lesson) {
    return Response.json(
      { error: "Classroom lesson not found" },
      { status: 404 },
    );
  }

  // Curriculum objectives are loaded only through the lesson's own course.
  // Treat stored text as data and bound it before it enters the model context.
  const topic = lesson.topicId
    ? await prisma.topic.findFirst({
        where: { id: lesson.topicId, courseId: session.courseId },
        select: {
          title: true,
          learningObjectives: true,
        },
      })
    : null;
  const learningObjectives = Array.isArray(topic?.learningObjectives)
    ? topic.learningObjectives
        .filter((objective): objective is string =>
          typeof objective === "string" && objective.trim().length > 0,
        )
        .map((objective) => objective.trim().slice(0, 300))
        .slice(0, 8)
    : [];

  const historyRows = await prisma.classroomEvent.findMany({
    where: {
      sessionId,
      sequence: { lt: learnerMessageEvent.sequence },
      kind: { in: ["LEARNER_MESSAGE", "TEACHER_TURN"] },
    },
    orderBy: { sequence: "desc" },
    take: 12,
    select: { kind: true, payload: true },
  });
  const conversationHistory = toTutorHistory(
    historyRows.reverse().flatMap((event) => {
      if (typeof event.payload !== "object" || event.payload === null) {
        return [];
      }
      const payload = event.payload as Record<string, unknown>;
      const content = payload.message;
      if (typeof content !== "string") return [];
      return [
        {
          role:
            event.kind === "LEARNER_MESSAGE"
              ? ("STUDENT" as const)
              : ("TUTOR" as const),
          content,
        },
      ];
    }),
  );

  const teachingMode = teachingModes.includes(
    lesson.teachingMode as TeachingMode,
  )
    ? (lesson.teachingMode as TeachingMode)
    : "lecture";
  const explanationStyle = explanationStyles.includes(
    lesson.explanationStyle as ExplanationStyle,
  )
    ? (lesson.explanationStyle as ExplanationStyle)
    : "standard_university";

  try {
    const tutor = await tutorRespond({
      lessonId: session.lessonId,
      message: input.message,
      teachingMode,
      explanationStyle,
      conversationHistory,
      topicTitle: topic?.title.slice(0, 200) ?? undefined,
      learningObjectives,
    });

    const teacherPayload = {
      question: input.message,
      message: tutor.answer,
      checkForUnderstanding: tutor.checkForUnderstanding,
      practiceTask: tutor.practiceTask,
      citations: tutor.citations,
      agentKind: "TEACHER",
      whiteboardActionCount: tutor.whiteboardActions.length,
    };
    if (Buffer.byteLength(JSON.stringify(teacherPayload), "utf8") > 16 * 1024) {
      return Response.json(
        {
          error: "The teacher response exceeded the classroom event size limit",
        },
        { status: 502 },
      );
    }

    const persisted = await prisma.$transaction(async (tx) => {
      // Lock before the final lifecycle check. This linearizes the turn with
      // host pause/end/cancel and avoids writing an answer after termination.
      await tx.$queryRaw`
        SELECT "id"
        FROM "ClassroomSession"
        WHERE "id" = ${sessionId}
        FOR UPDATE
      `;

      const duplicate = await tx.classroomEvent.findUnique({
        where: {
          sessionId_commandId: { sessionId, commandId: input.commandId },
        },
      });
      if (duplicate) {
        if (!isSameTeacherCommand(duplicate, input.message, teacherAgentId)) {
          throw new ClassroomIdempotencyConflictError();
        }
        const relatedEvents = await tx.classroomEvent.findMany({
          where: {
            sessionId,
            OR: [
              { commandId: input.commandId },
              { commandId: { startsWith: `${input.commandId}:` } },
            ],
          },
          orderBy: { sequence: "asc" },
        });
        return {
          teacherTurn: duplicate,
          events: relatedEvents.length ? relatedEvents : [duplicate],
          duplicate: true,
        };
      }

      const current = await tx.classroomSession.findUnique({
        where: { id: sessionId },
        select: { status: true },
      });
      if (!current || current.status !== "LIVE") return null;

      const teacherTurn = await appendClassroomEvent(tx, {
        sessionId,
        commandId: input.commandId,
        kind: "TEACHER_TURN",
        actorParticipantId: teacherAgentId,
        payload: teacherPayload,
      });
      const events = [teacherTurn.event];

      for (const [index, action] of tutor.whiteboardActions.entries()) {
        const whiteboardEvent = await appendClassroomEvent(tx, {
          sessionId,
          commandId: `${input.commandId}:wb:${index}`,
          kind: "WHITEBOARD_COMMAND",
          actorParticipantId: teacherAgentId,
          payload: {
            parentCommandId: input.commandId,
            orderIndex: index,
            command: action,
          },
        });
        events.push(whiteboardEvent.event);
      }

      const checkForUnderstanding = await appendClassroomEvent(tx, {
        sessionId,
        commandId: `${input.commandId}:cfu`,
        kind: "CHECK_FOR_UNDERSTANDING",
        actorParticipantId: teacherAgentId,
        payload: {
          parentCommandId: input.commandId,
          question: tutor.checkForUnderstanding,
        },
      });
      events.push(checkForUnderstanding.event);

      return {
        teacherTurn: teacherTurn.event,
        events,
        duplicate: false,
      };
    });

    if (!persisted) {
      return Response.json(
        {
          error: "Classroom ended while the teacher was preparing a response",
        },
        { status: 409 },
      );
    }

    return Response.json(
      {
        event: serializeEvent(persisted.teacherTurn),
        events: persisted.events.map(serializeEvent),
        duplicate: persisted.duplicate,
      },
      {
        status: persisted.duplicate ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    if (error instanceof ClassroomIdempotencyConflictError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof TutorRefusalError) {
      return Response.json({ error: error.message }, { status: 422 });
    }
    if (error instanceof TutorTimeoutError) {
      return Response.json({ error: error.message }, { status: 504 });
    }
    if (error instanceof TutorConfigurationError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (
      error instanceof TutorOutputError ||
      error instanceof TutorProviderError
    ) {
      return Response.json({ error: error.message }, { status: 502 });
    }

    return Response.json(
      {
        error: "Unable to complete the AI teacher turn. Please try again.",
      },
      { status: 500 },
    );
  }
}
