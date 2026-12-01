import { prisma } from "./client";
import { chunkText } from "./chunking";

export { chunkText } from "./chunking";

export async function upsertChunks(materialId: string, text: string) {
  const chunks = chunkText(text);
  await prisma.chunk.deleteMany({ where: { materialId } });

  await prisma.$transaction(
    chunks.map((content, ordinal) =>
      prisma.chunk.create({
        data: {
          materialId,
          content,
          ordinal,
          tokenCount: Math.ceil(content.length / 4),
          metadata: { source: "ingestion-pipeline" }
        }
      })
    )
  );

  return chunks.length;
}
