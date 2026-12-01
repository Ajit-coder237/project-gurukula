import { describe, expect, it } from "vitest";
import { tutorosPalette } from "./theme";

describe("TutorOS palette", () => {
  it("exposes the core theme tokens", () => {
    expect(tutorosPalette.background).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(tutorosPalette.surface).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(tutorosPalette.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(tutorosPalette.text).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });
});
