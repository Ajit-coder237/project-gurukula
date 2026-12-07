import { z } from "zod";
import { whiteboardCommandSchema } from "../whiteboard/commands";

export const classroomEventCommandSchema = z.discriminatedUnion("kind", [
  z
    .object({
      contractVersion: z.literal(1),
      commandId: z.string().uuid(),
      kind: z.literal("LEARNER_MESSAGE"),
      payload: z
        .object({
          message: z.string().trim().min(1).max(4_000),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      contractVersion: z.literal(1),
      commandId: z.string().uuid(),
      kind: z.literal("WHITEBOARD_COMMAND"),
      payload: z
        .object({
          command: whiteboardCommandSchema,
        })
        .strict(),
    })
    .strict(),
]);

export const classroomEventCursorSchema = z.object({
  afterSequence: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
