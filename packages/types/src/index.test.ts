import { describe, expect, expectTypeOf, it } from "vitest";
import type { TeachingMode, ExplanationStyle, WhiteboardCommandType, JsonObject, WhiteboardCommand } from "./index";

describe("shared TutorOS types", () => {
  it("keeps the supported teaching modes explicit", () => {
    expectTypeOf<TeachingMode>().toEqualTypeOf<
      "lecture" | "socratic" | "problem_solving" | "quiz" | "revision" | "exam_prep"
    >();
    expect(true).toBe(true);
  });

  it("models whiteboard payloads as recursively JSON-compatible objects", () => {
    expectTypeOf<WhiteboardCommand["payload"]>().toEqualTypeOf<JsonObject>();
    const payload: JsonObject = { label: "x", points: [{ x: 1, y: 2 }], metadata: { visible: true }, optional: null };
    expect(payload.label).toBe("x");
  });

  it("keeps explanation and whiteboard command contracts typed", () => {
    expectTypeOf<ExplanationStyle>().toEqualTypeOf<
      "simple" | "standard_university" | "exam_focused" | "intuitive" | "formal_proof"
    >();
    expectTypeOf<WhiteboardCommandType>().toEqualTypeOf<
      "write_text" | "draw_arrow" | "draw_box" | "draw_graph_axes" | "plot_points" |
      "connect_concepts" | "clear_region" | "highlight_region" | "show_formula"
    >();
  });
});
