import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import {
  createProvenanceChunks,
  replaceMaterialChunksWithEmbeddings,
} from "@tutoros/db/ingestion";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  createEmbeddings,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
} from "@/lib/ingestion/embeddings";

const schema = z.object({
  materialId: z.string().min(1),
  text: z.string().trim().min(20).max(1_000_000),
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

    const material = await prisma.courseMaterial.findFirst({
      where: {
        id: payload.materialId,
        course: { userId: user.id },
      },
      select: { id: true, courseId: true },
    });
    if (!material) {
      return Response.json({ error: "Material not found" }, { status: 404 });
    }

    await prisma.courseMaterial.update({
      where: { id: material.id },
      data: { ingestionStatus: "PROCESSING", ingestionError: null },
    });

    const preparedChunks = createProvenanceChunks([
      { text: payload.text, sectionLabel: "Extracted text" },
    ]);
    const vectors = await createEmbeddings(
      preparedChunks.map((chunk) => chunk.content),
    );
    const chunks = await replaceMaterialChunksWithEmbeddings(
      material.id,
      preparedChunks,
      vectors,
      EMBEDDING_MODEL,
      EMBEDDING_DIMENSIONS,
    );

    return Response.json(
      {
        chunkCount: chunks.length,
        embeddingModel: EMBEDDING_MODEL,
        embeddingDimensions: EMBEDDING_DIMENSIONS,
      },
      { status: 200 },
    );
  } catch (error) {
    if (materialId) {
      await prisma.courseMaterial
        .updateMany({
          where: { id: materialId, course: { userId: user.id } },
          data: {
            ingestionStatus: "FAILED",
            ingestionError: "Text ingestion or embedding generation failed.",
          },
        })
        .catch(() => undefined);
    }

    if (error instanceof z.ZodError) {
      return Response.json(
        { error: "Invalid ingestion payload", issues: error.issues },
        { status: 400 },
      );
    }

    return Response.json(
      { error: "Text ingestion or embedding generation failed." },
      { status: 502 },
    );
  }
}
