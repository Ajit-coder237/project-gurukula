import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { POST } from "../app/api/ingestion/route";

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    courseMaterial: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

vi.mock("@tutoros/db/ingestion", () => ({
  createProvenanceChunks: vi.fn(),
  replaceMaterialChunksWithEmbeddings: vi.fn(),
}));

vi.mock("@/lib/ingestion/embeddings", () => ({
  createEmbeddings: vi.fn(),
  EMBEDDING_DIMENSIONS: 1536,
  EMBEDDING_MODEL: "text-embedding-3-small",
}));

function request() {
  return new Request("http://localhost/api/ingestion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      materialId: "material-foreign",
      text: "This is a sufficiently long extracted course text for ingestion.",
    }),
  });
}

describe("legacy text ingestion API ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
  });

  it("rejects anonymous requests before parsing or mutating material data", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(prisma.courseMaterial.findFirst).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
  });

  it("rejects a material owned by another user before changing ingestion state", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Material not found" });
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "material-foreign",
          course: { userId: "owner-1" },
        },
      }),
    );
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
  });

  it("ingests text for an owned material and persists its embeddings", async () => {
    const { createProvenanceChunks, replaceMaterialChunksWithEmbeddings } =
      await import("@tutoros/db/ingestion");
    const { createEmbeddings } = await import("@/lib/ingestion/embeddings");
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "material-owned",
      courseId: "course-owned",
    } as never);
    vi.mocked(prisma.courseMaterial.update).mockResolvedValue({} as never);
    vi.mocked(createProvenanceChunks).mockReturnValue([
      {
        content: "A sufficiently long chunk of owned course material.",
        metadata: {},
      },
    ] as never);
    vi.mocked(createEmbeddings).mockResolvedValue([[0.1, 0.2]] as never);
    vi.mocked(replaceMaterialChunksWithEmbeddings).mockResolvedValue([
      { id: "chunk-1" },
    ] as never);

    const response = await POST(
      new Request("http://localhost/api/ingestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          materialId: "material-owned",
          text: "This is a sufficiently long extracted course text for ingestion.",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      chunkCount: 1,
      embeddingModel: "text-embedding-3-small",
      embeddingDimensions: 1536,
    });
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "material-owned", course: { userId: "owner-1" } },
      }),
    );
    expect(prisma.courseMaterial.update).toHaveBeenCalledWith({
      where: { id: "material-owned" },
      data: { ingestionStatus: "PROCESSING", ingestionError: null },
    });
    expect(createProvenanceChunks).toHaveBeenCalledOnce();
    expect(createEmbeddings).toHaveBeenCalledOnce();
    expect(replaceMaterialChunksWithEmbeddings).toHaveBeenCalledWith(
      "material-owned",
      expect.any(Array),
      [[0.1, 0.2]],
      "text-embedding-3-small",
      1536,
    );
    expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing material without mutating ingestion state", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Material not found" });
    expect(prisma.courseMaterial.update).not.toHaveBeenCalled();
    expect(prisma.courseMaterial.updateMany).not.toHaveBeenCalled();
  });
});
