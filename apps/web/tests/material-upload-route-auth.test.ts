import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@tutoros/db/client";
import { enqueueIngestionJob } from "@tutoros/db/ingestion-jobs";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { synchronizeCourseIngestionStatus } from "@/lib/ingestion/course-status";
import { getPrivateObjectStore } from "@/lib/storage/private-object-store";
import { POST } from "../app/api/courses/[courseId]/materials/route";

const db = vi.hoisted(() => ({
  findCourse: vi.fn(),
  findDuplicate: vi.fn(),
  createMaterial: vi.fn(),
  updateMaterials: vi.fn(),
}));
const store = vi.hoisted(() => ({ put: vi.fn(), delete: vi.fn() }));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    course: { findFirst: db.findCourse },
    courseMaterial: {
      findFirst: db.findDuplicate,
      create: db.createMaterial,
      updateMany: db.updateMaterials,
    },
  },
}));
vi.mock("@tutoros/db/ingestion-jobs", () => ({
  enqueueIngestionJob: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/ingestion/document-extractor", () => ({
  detectDocumentFormat: () => "pdf",
  DocumentIngestionError: class DocumentIngestionError extends Error {},
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
}));
vi.mock("@/lib/ingestion/course-status", () => ({
  synchronizeCourseIngestionStatus: vi.fn(),
}));
vi.mock("@/lib/storage/private-object-store", () => ({
  getPrivateObjectStore: vi.fn(() => store),
}));

function uploadRequest() {
  const form = new FormData();
  form.append(
    "file",
    new File(["%PDF-1.7 test document"], "calculus-notes.pdf", {
      type: "application/pdf",
    }),
  );
  form.append("materialType", "NOTES");
  return new Request("http://localhost/api/courses/course-owned/materials", {
    method: "POST",
    body: form,
  });
}

describe("course material upload ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue({
      id: "owner-1",
    } as never);
    db.findCourse.mockResolvedValue({ id: "course-owned" });
    db.findDuplicate.mockResolvedValue(null);
    db.createMaterial.mockResolvedValue({ id: "material-created" });
    vi.mocked(enqueueIngestionJob).mockResolvedValue({
      id: "job-created",
      status: "QUEUED",
    } as never);
    vi.mocked(synchronizeCourseIngestionStatus).mockResolvedValue(undefined);
    vi.mocked(getPrivateObjectStore).mockReturnValue(store as never);
    store.put.mockResolvedValue(undefined);
    store.delete.mockResolvedValue(undefined);
  });

  it("returns 404 for a course not owned by the current user before reading upload data", async () => {
    db.findCourse.mockResolvedValue(null);

    const response = await POST(uploadRequest(), {
      params: Promise.resolve({ courseId: "course-foreign" }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Course not found" });
    expect(db.findCourse).toHaveBeenCalledWith({
      where: { id: "course-foreign", userId: "owner-1" },
      select: { id: true },
    });
    expect(db.findDuplicate).not.toHaveBeenCalled();
    expect(db.createMaterial).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
    expect(enqueueIngestionJob).not.toHaveBeenCalled();
  });

  it("stores and queues a material only after resolving its owned course", async () => {
    const response = await POST(uploadRequest(), {
      params: Promise.resolve({ courseId: "course-owned" }),
    });

    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toMatchObject({
      jobId: "job-created",
      title: "calculus-notes.pdf",
      format: "pdf",
      ingestionStatus: "PROCESSING",
      jobStatus: "QUEUED",
    });
    expect(body.materialId).toEqual(expect.any(String));
    expect(db.findCourse).toHaveBeenCalledWith({
      where: { id: "course-owned", userId: "owner-1" },
      select: { id: true },
    });
    expect(db.findDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ courseId: "course-owned" }),
      }),
    );
    expect(db.createMaterial).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          courseId: "course-owned",
          title: "calculus-notes.pdf",
          materialType: "NOTES",
          mimeType: "application/pdf",
          ingestionStatus: "PENDING",
        }),
      }),
    );
    expect(store.put).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.stringContaining("courses/course-owned/materials/"),
        contentType: "application/pdf",
        body: expect.any(Uint8Array),
        sha256: expect.any(String),
      }),
    );
    expect(enqueueIngestionJob).toHaveBeenCalledWith(body.materialId);
    expect(synchronizeCourseIngestionStatus).toHaveBeenCalledWith(
      "course-owned",
    );
  });
});
