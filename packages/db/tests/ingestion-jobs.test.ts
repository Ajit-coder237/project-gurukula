import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/client", () => ({
  prisma: {
    $queryRaw: vi.fn(),
  },
}));

import { prisma } from "../src/client";
import {
  calculateIngestionRetryDelayMs,
  claimNextIngestionJob,
  enqueueIngestionJob,
} from "../src/ingestion-jobs";

const queryMock = prisma.$queryRaw as unknown as {
  mockResolvedValue: (value: unknown) => void;
  mock: { calls: Array<[TemplateStringsArray, ...unknown[]]> };
};

describe("durable ingestion jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses bounded exponential retry delays", () => {
    expect(calculateIngestionRetryDelayMs(1)).toBe(1_000);
    expect(calculateIngestionRetryDelayMs(2)).toBe(2_000);
    expect(calculateIngestionRetryDelayMs(3)).toBe(4_000);
    expect(calculateIngestionRetryDelayMs(4)).toBe(8_000);
    expect(calculateIngestionRetryDelayMs(99)).toBe(5 * 60 * 1000);
    expect(calculateIngestionRetryDelayMs(-1)).toBe(1_000);
    expect(calculateIngestionRetryDelayMs(Number.NaN)).toBe(1_000);
  });

  it("claims a job through the SKIP LOCKED PostgreSQL statement", async () => {
    const job = {
      id: "job-1",
      materialId: "material-1",
      attempts: 1,
      maxAttempts: 4,
    };
    queryMock.mockResolvedValue([job]);

    await expect(claimNextIngestionJob("worker-a")).resolves.toEqual(job);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(queryMock.mock.calls[0][0].join("")).toContain(
      "FOR UPDATE SKIP LOCKED",
    );
    expect(queryMock.mock.calls[0][0].join("")).toContain(
      'UPDATE "IngestionJob"',
    );
  });

  it("returns null when no job is due", async () => {
    queryMock.mockResolvedValue([]);
    await expect(claimNextIngestionJob("worker-a")).resolves.toBeNull();
  });

  it("rejects unsafe retry limits before touching the database", async () => {
    await expect(enqueueIngestionJob("material-1", 0)).rejects.toThrow(
      "between 1 and 10",
    );
    await expect(enqueueIngestionJob("material-1", 11)).rejects.toThrow(
      "between 1 and 10",
    );
  });
});
