export const MAX_TUTOR_HISTORY_MESSAGES = 12;
export const MAX_TUTOR_HISTORY_MESSAGE_LENGTH = 4_000;

export type StoredTutorMessage = {
  role: "STUDENT" | "TUTOR" | "SYSTEM" | "TOOL";
  content: string;
};

export type TutorHistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

/**
 * Converts persisted lesson messages into a bounded, chronological model
 * context. System/tool messages are intentionally excluded from this contract.
 */
export function toTutorHistory(
  messages: StoredTutorMessage[],
): TutorHistoryMessage[] {
  return messages
    .filter((message) => message.role === "STUDENT" || message.role === "TUTOR")
    .slice(-MAX_TUTOR_HISTORY_MESSAGES)
    .flatMap((message) => {
      const content = message.content
        .trim()
        .slice(0, MAX_TUTOR_HISTORY_MESSAGE_LENGTH);
      if (!content) return [];

      return [
        {
          role: message.role === "STUDENT" ? "user" : "assistant",
          content,
        },
      ];
    });
}
