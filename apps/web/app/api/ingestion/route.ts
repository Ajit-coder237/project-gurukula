import { prisma } from "@tutoros/db/client";
import { upsertChunks } from "@tutoros/db/ingestion";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { z } from "zod";

const schema = z.object({
  materialId: z.string().min(1),
  text: z.string().trim().min(20).max(1_000_000)
});

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  let materialId: string | undefined;
  try {
    const payload = schema.parse(await req.json());
    materialId = payload.materialId;

    // Verify ownership before changing ingestion state or writing chunks.
    const material = await prisma.courseMaterial.findFirst({
      where: {
        id: payload.materialId,
        course: { userId: user.id }
      },
      select: { id: true }
    });
    if (!material) {
      return Response.json({ error: "Material not found" }, { status: 404 });
    }

    await prisma.courseMaterial.update({
      where: { id: material.id },
      data: { ingestionStatus: "PROCESSING" }
    });

    const count = await upsertChunks(material.id, payload.text);

    await prisma.courseMaterial.update({
      where: { id: material.id },
      data: { ingestionStatus: "COMPLETED" }
    });

    return Response.json({ chunkCount: count });
  } catch (error) {
    if (materialId) {
      await prisma.courseMaterial.updateMany({
        where: { id: materialId, course: { userId: user.id } },
        data: { ingestionStatus: "FAILED" }
      }).catch(() => undefined);
    }
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to ingest material" },
      { status: 400 }
    );
  }
}
