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
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({ id: "owner-1" } as never);
  });

  it("rejects anonymous requests before querying material records", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ courseId: "course-1", materialId: "material-1" }),
    });

    expect(response.status).toBe(401);
    expect(prisma.courseMaterial.findFirst).not.toHaveBeenCalled();
  });

  it("does not disclose another user's material or ingestion job", async () => {
    vi.mocked(prisma.courseMaterial.findFirst).mockResolvedValue(null);

    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ courseId: "course-foreign", materialId: "material-foreign" }),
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
});
