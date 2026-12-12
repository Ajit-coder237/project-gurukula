import { describe, expect, expectTypeOf, it } from "vitest";
import type { TeachingMode, ExplanationStyle, WhiteboardCommandType, JsonObject, WhiteboardCommand } from "./index";
import { CLASSROOM_CONTRACT_VERSION } from "./classroom";
import type { ClassroomEvent, ClassroomParticipantRole, ClassroomSessionStatus } from "./classroom";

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
  it("defines versioned classroom contracts and explicit lifecycle/roles", () => {
    expect(CLASSROOM_CONTRACT_VERSION).toBe(1);
    expectTypeOf<ClassroomSessionStatus>().toEqualTypeOf<
      "SCHEDULED" | "LIVE" | "PAUSED" | "ENDED" | "CANCELLED"
    >();
    expectTypeOf<ClassroomParticipantRole>().toEqualTypeOf<
      "HOST" | "TEACHER_AGENT" | "STUDENT" | "ASSISTANT_AGENT"
    >();
    const event: ClassroomEvent<{ message: string }> = {
      contractVersion: 1,
      eventId: "evt_1",
      sessionId: "session_1",
      commandId: "cmd_1",
      sequence: 1,
      kind: "LEARNER_MESSAGE",
      actorParticipantId: "student_1",
      occurredAt: new Date(0).toISOString(),
      payload: { message: "Why?" },
    };
    expect(event.sequence).toBe(1);
  });

});
