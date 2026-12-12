import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("openai", () => ({
  default: class {
    embeddings = { create };
  },
}));
vi.mock("@/lib/ai-provider", () => import("../lib/ai-provider"));

const vector = (value: number) => new Array(1_536).fill(value);

describe("createEmbeddings", () => {
  beforeEach(() => {
    vi.resetModules();
    create.mockReset();
    vi.stubEnv("EMBEDDING_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "g");
  });

  it("accepts Gemini batches that omit index 0", async () => {
    create.mockResolvedValue({
      data: [{ embedding: vector(0.1) }, { index: 1, embedding: vector(0.2) }],
    });
    const { createEmbeddings, EMBEDDING_MODEL } = await import("../lib/ingestion/embeddings");

    const result = await createEmbeddings(["first", "second"]);
    expect(result.map((embedding) => embedding[0])).toEqual([0.1, 0.2]);
    expect(EMBEDDING_MODEL).toBe("gemini-embedding-001");
  });

  it("rejects a batch with a missing vector instead of saving a hole", async () => {
    create.mockResolvedValue({ data: [{ index: 1, embedding: vector(0.2) }] });
    const { createEmbeddings } = await import("../lib/ingestion/embeddings");

    await expect(createEmbeddings(["first", "second"])).rejects.toThrow("incomplete batch");
  });
});
