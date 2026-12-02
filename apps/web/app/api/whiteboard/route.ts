import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";

const schema = z.object({
  lessonId: z.string().trim().min(1),
  commandType: z.enum([
    "write_text",
    "draw_arrow",
    "draw_box",
    "draw_graph_axes",
    "plot_points",
    "connect_concepts",
    "clear_region",
    "highlight_region",
    "show_formula",
  ]),
  payload: z.record(z.unknown()),
  orderIndex: z.number().int().min(0).max(10_000),
});

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const body = schema.parse(await req.json());

    // Whiteboard events are lesson data: never trust a client-provided lesson ID
    // until it has been scoped to the authenticated owner.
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
        commandType: body.commandType,
        payload: body.payload as Prisma.InputJsonObject,
        orderIndex: body.orderIndex,
      },
    });

    return Response.json(event, { status: 201 });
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
