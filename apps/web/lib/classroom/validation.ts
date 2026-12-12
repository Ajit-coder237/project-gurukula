import { z } from "zod";

export const createClassroomSessionSchema = z
  .object({
    courseId: z.string().trim().min(1).max(128),
    lessonId: z.string().trim().min(1).max(128).optional(),
    title: z.string().trim().min(1).max(120),
  })
  .strict();

export const joinClassroomSessionSchema = z
  .object({
    inviteToken: z
      .string()
      .length(43)
      .regex(/^[A-Za-z0-9_-]{43}$/, "Invalid classroom invitation."),
  })
  .strict();

export const classroomLifecycleSchema = z
  .object({
    action: z.enum(["START", "PAUSE", "RESUME", "END", "CANCEL"]),
  })
  .strict();

export type CreateClassroomSessionPayload = z.infer<
  typeof createClassroomSessionSchema
>;
export type JoinClassroomSessionPayload = z.infer<
  typeof joinClassroomSessionSchema
>;
export type ClassroomLifecyclePayload = z.infer<
  typeof classroomLifecycleSchema
>;
