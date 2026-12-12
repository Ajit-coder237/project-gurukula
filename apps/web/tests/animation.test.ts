import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  animationRequestSchema,
  queueAnimation,
  refreshAnimationJob,
} from "../lib/animation";
import { GET as getStatus } from "../app/api/animation/[jobId]/route";
import { GET as getVideo } from "../app/api/animation/[jobId]/video/route";

const db = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@tutoros/db/client", () => ({
  prisma: {
    animationJob: { create: db.create, update: db.update, findFirst: db.findFirst },
  },
}));
vi.mock("@/lib/auth", () => ({ getOrCreateCurrentUser: vi.fn() }));
vi.mock("@/lib/animation", () => import("../lib/animation"));

const request = {
  conceptType: "graphing_functions" as const,
  spec: { title: "Slope", steps: ["Rise over run"], function: "linear" as const, points: [], xRange: [-4, 4] as [number, number] },
};
const params = (jobId: string) => ({ params: Promise.resolve({ jobId }) });
let worker: MockInstance<typeof fetch>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ANIMATION_SERVICE_TOKEN", "test-token");
  vi.mocked(getOrCreateCurrentUser).mockResolvedValue({ id: "owner-1" } as never);
  worker = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  worker.mockRestore();
  vi.unstubAllEnvs();
});

describe("animation spec", () => {
  it("accepts a valid spec and applies defaults", () => {
    const parsed = animationRequestSchema.parse({
      conceptType: "calculus_intuition",
      spec: { title: "Area" },
    });
    expect(parsed.spec).toMatchObject({ steps: [], points: [], xRange: [-4, 4] });
  });

  it.each([
    ["unknown function", { title: "x", function: "__import__('os')" }],
    ["too many steps", { title: "x", steps: Array(7).fill("step") }],
    ["point outside range", { title: "x", points: [[9, 0]] }],
    ["reversed range", { title: "x", xRange: [4, -4] }],
    ["extra keys", { title: "x", code: "print(1)" }],
  ])("rejects %s", (_label, spec) => {
    expect(
      animationRequestSchema.safeParse({ conceptType: "graphing_functions", spec }).success,
    ).toBe(false);
  });
});

describe("queueAnimation", () => {
  it("sends the spec to the worker with the service token", async () => {
    db.create.mockResolvedValue({ id: "job-1", status: "QUEUED" });
    worker.mockResolvedValue(new Response(null, { status: 202 }));

    expect(await queueAnimation("lesson-1", request)).toEqual({ jobId: "job-1", status: "QUEUED" });
    const [, init] = worker.mock.calls[0]!;
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer test-token" });
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({
      job_id: "job-1",
      spec: request.spec,
    });
  });

  it("marks the job failed when the worker is unreachable", async () => {
    db.create.mockResolvedValue({ id: "job-2", status: "QUEUED" });
    db.update.mockResolvedValue({ id: "job-2", status: "FAILED", error: "Animation service unavailable" });
    worker.mockRejectedValue(new TypeError("fetch failed"));

    expect(await queueAnimation("lesson-1", request)).toMatchObject({ status: "FAILED" });
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "job-2" },
      data: { status: "FAILED", error: "Animation service unavailable" },
    });
  });
});

describe("refreshAnimationJob", () => {
  it("records completion and exposes an app-relative video URL", async () => {
    worker.mockResolvedValue(Response.json({ status: "COMPLETED" }));
    db.update.mockResolvedValue({ id: "job-3", status: "COMPLETED", error: null });

    expect(await refreshAnimationJob({ id: "job-3", status: "RENDERING" })).toEqual({
      jobId: "job-3",
      status: "COMPLETED",
      videoUrl: "/api/animation/job-3/video",
    });
  });

  it("hides worker error details from the browser", async () => {
    worker.mockResolvedValue(Response.json({ status: "FAILED", error: "/srv/media/secret trace" }));
    db.update.mockImplementation(async ({ data }) => ({ id: "job-4", ...data }));

    const view = await refreshAnimationJob({ id: "job-4", status: "RENDERING" });
    expect(view).toMatchObject({ status: "FAILED", error: "Rendering failed" });
  });

  it("does not call the worker for finished jobs", async () => {
    await refreshAnimationJob({ id: "job-5", status: "FAILED", error: "x" });
    expect(worker).not.toHaveBeenCalled();
  });
});

describe("animation status and video routes", () => {
  it.each([
    ["status", () => getStatus(new Request("http://localhost/api/animation/job-1"), params("job-1"))],
    ["video", () => getVideo(new Request("http://localhost/api/animation/job-1/video"), params("job-1"))],
  ])("rejects anonymous %s requests", async (_label, call) => {
    vi.mocked(getOrCreateCurrentUser).mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(db.findFirst).not.toHaveBeenCalled();
  });

  it("scopes jobs to the lesson owner", async () => {
    db.findFirst.mockResolvedValue(null);
    const response = await getStatus(new Request("http://localhost/api/animation/job-9"), params("job-9"));
    expect(response.status).toBe(404);
    expect(db.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "job-9", lesson: { userId: "owner-1" } } }),
    );
  });

  it("streams a finished video and forwards Range for seeking", async () => {
    db.findFirst.mockResolvedValue({ id: "job-1" });
    worker.mockResolvedValue(
      new Response("partial", {
        status: 206,
        headers: { "content-type": "video/mp4", "content-range": "bytes 0-6/100" },
      }),
    );

    const response = await getVideo(
      new Request("http://localhost/api/animation/job-1/video", { headers: { range: "bytes=0-6" } }),
      params("job-1"),
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-6/100");
    expect(await response.text()).toBe("partial");
    expect((worker.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Range: "bytes=0-6" });
  });
});
