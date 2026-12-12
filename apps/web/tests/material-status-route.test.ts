import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { GET } from "../app/api/courses/[courseId]/materials/[materialId]/route";

vi.mock("@tutoros/db/client", () => ({
  prisma: { courseMaterial: { findFirst: vi.fn() } },
}));

vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: vi.fn(),
}));

describe("course material status API ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
  });

  it("rejects anonymous requests before querying material records", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({
        courseId: "course-1",
        materialId: "material-1",
      }),
    });

    expect(response.status).toBe(401);
    expect(prisma.courseMaterial.findFirst).not.toHaveBeenCalled();
  });

  it("does not disclose another user's material or ingestion job", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({
        courseId: "course-foreign",
        materialId: "material-foreign",
      }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Material not found" });
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "material-foreign",
          courseId: "course-foreign",
          course: { userId: "owner-1" },
        },
      }),
    );
  });

  it("returns ingestion status only for the authenticated course owner", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue({
      id: "material-owned",
      title: "Calculus notes",
      ingestionStatus: "COMPLETED",
      ingestionError: null,
      ingestionJob: {
        status: "COMPLETED",
        attempts: 1,
        maxAttempts: 5,
        runAt: null,
        lastError: null,
      },
      _count: { chunks: 12 },
    } as never);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({
        courseId: "course-owned",
        materialId: "material-owned",
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    expect(await response.json()).toEqual({
      materialId: "material-owned",
      title: "Calculus notes",
      ingestionStatus: "COMPLETED",
      ingestionError: null,
      activeChunkCount: 12,
      job: {
        status: "COMPLETED",
        attempts: 1,
        maxAttempts: 5,
        runAt: null,
        lastError: null,
      },
    });
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "material-owned",
          courseId: "course-owned",
          course: { userId: "owner-1" },
        },
      }),
    );
  });

  it("returns 404 when an owned course does not contain the requested material", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({
        courseId: "course-owned",
        materialId: "missing-material",
      }),
    });

    expect(response.status).toBe(404);
    expect(prisma.courseMaterial.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "missing-material",
          courseId: "course-owned",
          course: { userId: "owner-1" },
        },
      }),
    );
  });
});
