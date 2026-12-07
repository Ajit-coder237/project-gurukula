import { describe, expect, it } from "vitest";
import {
  createClassroomSecret,
  hashClassroomSecret,
  isSameOriginRequest,
} from "../lib/classroom/security";

describe("classroom credentials", () => {
  it("generates unique URL-safe 256-bit secrets", () => {
    const first = createClassroomSecret();
    const second = createClassroomSecret();

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });

  it("persists only a deterministic SHA-256 digest", () => {
    const token = createClassroomSecret();
    const digest = hashClassroomSecret(token);

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(hashClassroomSecret(token));
    expect(digest).not.toBe(token);
  });

  it("accepts an exact same-origin Origin header", () => {
    expect(
      isSameOriginRequest(
        new Request("https://gurukula.example/api/classrooms", {
          headers: { Origin: "https://gurukula.example" },
        }),
      ),
    ).toBe(true);
  });

  it("uses Referer only when Origin is absent", () => {
    expect(
      isSameOriginRequest(
        new Request("https://gurukula.example/api/classrooms", {
          headers: { Referer: "https://gurukula.example/courses/1" },
        }),
      ),
    ).toBe(true);
  });

  it("rejects cross-origin, malformed, and missing browser context", () => {
    expect(
      isSameOriginRequest(
        new Request("https://gurukula.example/api/classrooms", {
          headers: { Origin: "https://attacker.example" },
        }),
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        new Request("https://gurukula.example/api/classrooms", {
          headers: { Origin: "null" },
        }),
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        new Request("https://gurukula.example/api/classrooms"),
      ),
    ).toBe(false);
  });
});
