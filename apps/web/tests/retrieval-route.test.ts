import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { retrieveCourseContext } from "@tutoros/db/retrieval";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { createQueryEmbedding } from "@/lib/ingestion/embeddings";
import { POST } from "../app/api/retrieval/route";

const mocks = vi.hoisted(() => ({
  findCourse: vi.fn(),
  retrieve: vi.fn(),
  authenticate: vi.fn(),
  embed: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: { course: { findFirst: mocks.findCourse } },
}));
vi.mock("@tutoros/db/retrieval", () => ({
  retrieveCourseContext: mocks.retrieve,
}));
vi.mock("@/lib/auth", () => ({
  getOrCreateCurrentUser: mocks.authenticate,
}));
vi.mock("@/lib/ingestion/embeddings", () => ({
  createQueryEmbedding: mocks.embed,
}));

function request(body: unknown) {
  return new Request("http://localhost/api/retrieval", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("course retrieval route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
    vi.mocked(prisma.course.findFirst).mockResolvedValue({
      id: "course-1",
    } as never);
    vi.mocked(createQueryEmbedding).mockResolvedValue([0.1, 0.2]);
    vi.mocked(retrieveCourseContext).mockResolvedValue([
      {
        chunkId: "chunk-1",
        materialId: "material-1",
        title: "Course notes",
        snippet: "Relevant source text",
        score: 0.02,
        pageNumber: 3,
      },
    ] as never);
  });

  it("returns course-scoped retrieved context for the authenticated owner", async () => {
    const response = await POST(
      request({
        courseId: "course-1",
        query: "Explain the central idea",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      contexts: [
        {
          chunkId: "chunk-1",
          materialId: "material-1",
          title: "Course notes",
          snippet: "Relevant source text",
          score: 0.02,
          pageNumber: 3,
        },
      ],
    });
    expect(prisma.course.findFirst).toHaveBeenCalledWith({
      where: { id: "course-1", userId: "owner-1" },
      select: { id: true },
    });
    expect(retrieveCourseContext).toHaveBeenCalledWith(
      "course-1",
      "Explain the central idea",
      5,
      [0.1, 0.2],
    );
  });

  it("rejects anonymous requests before database access", async () => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null as never);

    const response = await POST(
      request({
        courseId: "course-1",
        query: "Explain the central idea",
      }),
    );

    expect(response.status).toBe(401);
    expect(prisma.course.findFirst).not.toHaveBeenCalled();
    expect(retrieveCourseContext).not.toHaveBeenCalled();
  });

  it("does not retrieve a course owned by another user", async () => {
    vi.mocked(prisma.course.findFirst).mockResolvedValue(null as never);

    const response = await POST(
      request({
        courseId: "course-foreign",
        query: "Explain the central idea",
      }),
    );

    expect(response.status).toBe(404);
    expect(retrieveCourseContext).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing course before embedding or retrieval", async () => {
    vi.mocked(prisma.course.findFirst).mockResolvedValue(null as never);

    const response = await POST(
      request({
        courseId: "course-missing",
        query: "Explain the central idea",
      }),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Course not found" });
    expect(createQueryEmbedding).not.toHaveBeenCalled();
    expect(retrieveCourseContext).not.toHaveBeenCalled();
  });

  it("returns a client error for malformed JSON and invalid payloads", async () => {
    const malformed = await POST(
      new Request("http://localhost/api/retrieval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      }),
    );
    const invalid = await POST(request({ courseId: "course-1", query: " " }));

    expect(malformed.status).toBe(400);
    expect(invalid.status).toBe(400);
    expect(prisma.course.findFirst).not.toHaveBeenCalled();
  });

  it("does not expose database errors or classify them as client errors", async () => {
    vi.mocked(prisma.course.findFirst).mockRejectedValue(
      new Error("postgres://internal-host/private-database"),
    );

    const response = await POST(
      request({
        courseId: "course-1",
        query: "Explain the central idea",
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe("Unable to retrieve course materials");
    expect(JSON.stringify(body)).not.toContain("internal-host");
  });

  it("returns a safe server error when retrieval fails", async () => {
    vi.mocked(retrieveCourseContext).mockRejectedValue(
      new Error("SQL statement and connection details"),
    );

    const response = await POST(
      request({
        courseId: "course-1",
        query: "Explain the central idea",
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe("Unable to retrieve course materials");
    expect(JSON.stringify(body)).not.toContain("SQL statement");
  });

  it("falls back to lexical retrieval when query embedding is unavailable", async () => {
    vi.mocked(createQueryEmbedding).mockRejectedValue(
      new Error("Embedding provider unavailable"),
    );

    const response = await POST(
      request({
        courseId: "course-1",
        query: "Explain the central idea",
      }),
    );

    expect(response.status).toBe(200);
    expect(retrieveCourseContext).toHaveBeenCalledWith(
      "course-1",
      "Explain the central idea",
      5,
      undefined,
    );
  });
});
