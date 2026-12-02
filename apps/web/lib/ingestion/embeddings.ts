import OpenAI from "openai";

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1_536;
const EMBEDDING_BATCH_SIZE = 32;

function createOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey)
    throw new Error("OPENAI_API_KEY is required for semantic course search.");
  return new OpenAI({ apiKey, maxRetries: 3, timeout: 60_000 });
}

export async function createEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.some((text) => !text.trim())) {
    throw new Error("Embedding inputs cannot be empty.");
  }

  const client = createOpenAIClient();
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
      if (item.index < 0 || item.index >= batch.length) {
        throw new Error(
          "The embedding provider returned an invalid item index.",
        );
      }
      ordered[item.index] = item.embedding;
    }

    if (ordered.some((embedding) => !embedding)) {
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
