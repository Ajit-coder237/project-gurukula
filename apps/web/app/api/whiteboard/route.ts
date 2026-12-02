import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { whiteboardCommandSchema } from "@/lib/whiteboard/commands";

const writeSchema = z.object({
  lessonId: z.string().trim().min(1),
  commandType: z.string().trim().min(1),
  payload: z.unknown(),
  orderIndex: z.number().int().min(0).max(10_000),
});

const lessonIdSchema = z.string().trim().min(1).max(128);

export async function GET(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const lessonIdResult = lessonIdSchema.safeParse(
    new URL(req.url).searchParams.get("lessonId"),
  );
  if (!lessonIdResult.success) {
    return Response.json(
      { error: "A valid lessonId is required" },
      { status: 400 },
    );
  }

  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonIdResult.data, userId: user.id },
    select: { id: true },
  });
  if (!lesson) {
    return Response.json({ error: "Lesson not found" }, { status: 404 });
  }

  const events = await prisma.whiteboardEvent.findMany({
    where: { lessonId: lesson.id },
    orderBy: [{ createdAt: "asc" }, { orderIndex: "asc" }, { id: "asc" }],
    select: {
      id: true,
      commandType: true,
      payload: true,
      orderIndex: true,
      createdAt: true,
    },
  });

  return Response.json({ events });
}

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const body = writeSchema.parse(await req.json());
    const command = whiteboardCommandSchema.safeParse({
      version: 1,
      type: body.commandType,
      payload: body.payload,
    });
    if (!command.success) {
      return Response.json(
        { error: "Invalid whiteboard command", issues: command.error.issues },
        { status: 400 },
      );
    }

    const lesson = await prisma.lesson.findFirst({
      where: { id: body.lessonId, userId: user.id },
      select: { id: true },
    });
    if (!lesson) {
      return Response.json({ error: "Lesson not found" }, { status: 404 });
    }

    const event = await prisma.whiteboardEvent.create({
      data: {
        lessonId: lesson.id,
        commandType: command.data.type,
        payload: command.data.payload as Prisma.InputJsonObject,
        orderIndex: body.orderIndex,
      },
    });

    return Response.json({ event }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json(
        { error: "Invalid whiteboard event", issues: error.issues },
        { status: 400 },
      );
    }

    return Response.json(
      { error: "Unable to save whiteboard event" },
      { status: 500 },
    );
  }
}
