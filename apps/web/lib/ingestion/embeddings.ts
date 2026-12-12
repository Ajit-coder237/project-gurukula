import { embeddingClient, embeddingModelName } from "@/lib/ai-provider";

// Stored with every vector; retrieval only compares vectors from the same model.
export const EMBEDDING_MODEL = embeddingModelName();
export const EMBEDDING_DIMENSIONS = 1_536;
const EMBEDDING_BATCH_SIZE = 32;

export async function createEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.some((text) => !text.trim())) {
    throw new Error("Embedding inputs cannot be empty.");
  }

  const client = embeddingClient();
  const embeddings: number[][] = [];

  for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(offset, offset + EMBEDDING_BATCH_SIZE);
    const response = await client.embeddings.create({
      model: EMBEDDING_MODEL,
      input: batch,
      dimensions: EMBEDDING_DIMENSIONS,
      encoding_format: "float",
    });

    const ordered = new Array<number[]>(batch.length);
    for (const item of response.data) {
      // Gemini omits `index` when it is 0 (protobuf drops default values).
      const index = item.index ?? 0;
      if (!Number.isInteger(index) || index < 0 || index >= batch.length) {
        throw new Error(
          "The embedding provider returned an invalid item index.",
        );
      }
      ordered[index] = item.embedding;
    }

    // Array.from turns holes into undefined; .some() alone skips holes.
    if (Array.from(ordered).some((embedding) => !embedding)) {
      throw new Error("The embedding provider returned an incomplete batch.");
    }
    if (
      ordered.some(
        (embedding) =>
          embedding.length !== EMBEDDING_DIMENSIONS ||
          embedding.some((value) => !Number.isFinite(value)),
      )
    ) {
      throw new Error("The embedding provider returned an invalid vector.");
    }

    embeddings.push(...ordered);
  }

  return embeddings;
}

export async function createQueryEmbedding(query: string): Promise<number[]> {
  const [embedding] = await createEmbeddings([query]);
  return embedding;
}
