import { describe, expect, it } from "vitest";
import {
  MAX_TUTOR_HISTORY_MESSAGE_LENGTH,
  MAX_TUTOR_HISTORY_MESSAGES,
  toTutorHistory,
} from "../lib/conversation-history";

describe("persisted tutor conversation history", () => {
  it("maps stored student and tutor messages to model roles in order", () => {
    expect(
      toTutorHistory([
        { role: "STUDENT", content: "What is a limit?" },
        { role: "TUTOR", content: "A limit describes a value approached." },
        { role: "STUDENT", content: "Can you give an example?" },
      ]),
    ).toEqual([
      { role: "user", content: "What is a limit?" },
      { role: "assistant", content: "A limit describes a value approached." },
      { role: "user", content: "Can you give an example?" },
    ]);
  });

  it("excludes system and tool records from conversational context", () => {
    expect(
      toTutorHistory([
        { role: "SYSTEM", content: "Internal instruction" },
        { role: "STUDENT", content: "Explain derivatives" },
        { role: "TOOL", content: "Internal tool result" },
      ]),
    ).toEqual([{ role: "user", content: "Explain derivatives" }]);
  });

  it("keeps only the most recent bounded number of messages", () => {
    const messages = Array.from(
      { length: MAX_TUTOR_HISTORY_MESSAGES + 3 },
      (_, index) => ({ role: "STUDENT" as const, content: `Message ${index}` }),
    );

    const history = toTutorHistory(messages);

    expect(history).toHaveLength(MAX_TUTOR_HISTORY_MESSAGES);
    expect(history[0]?.content).toBe("Message 3");
    expect(history.at(-1)?.content).toBe(
      `Message ${MAX_TUTOR_HISTORY_MESSAGES + 2}`,
    );
  });

  it("truncates oversized stored messages before model submission", () => {
    const history = toTutorHistory([
      {
        role: "STUDENT",
        content: "x".repeat(MAX_TUTOR_HISTORY_MESSAGE_LENGTH + 50),
      },
    ]);

    expect(history[0]?.content).toHaveLength(MAX_TUTOR_HISTORY_MESSAGE_LENGTH);
  });

  it("drops blank messages instead of sending empty turns", () => {
    expect(
      toTutorHistory([
        { role: "STUDENT", content: "   " },
        { role: "TUTOR", content: "A useful explanation" },
      ]),
    ).toEqual([{ role: "assistant", content: "A useful explanation" }]);
  });
});
