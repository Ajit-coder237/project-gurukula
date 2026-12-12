import { z } from "zod";

const generatedQuestionSchema = z
  .discriminatedUnion("questionType", [
    z
      .object({
        prompt: z.string().trim().min(1),
        questionType: z.literal("MCQ"),
        options: z
          .array(z.string().trim().min(1))
          .min(3)
          .max(5)
          .refine(
            (options) =>
              new Set(
                options.map((option) => option.normalize("NFKC").toLowerCase()),
              ).size === options.length,
            "MCQ options must be unique.",
          ),
        answerKey: z
          .object({ correctOption: z.string().trim().min(1) })
          .strict(),
        explanation: z.string().trim().min(1),
      })
      .strict(),
    z
      .object({
        prompt: z.string().trim().min(1),
        questionType: z.literal("SHORT_ANSWER"),
        options: z.never().optional(),
        answerKey: z
          .object({
            acceptedAnswers: z.array(z.string().trim().min(1)).min(1).max(5),
          })
          .strict(),
        explanation: z.string().trim().min(1),
      })
      .strict(),
  ])
  .superRefine((question, context) => {
    if (
      question.questionType === "MCQ" &&
      !question.options.some(
        (option) =>
          option.normalize("NFKC").toLowerCase() ===
          question.answerKey.correctOption.normalize("NFKC").toLowerCase(),
      )
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "The MCQ answer key must exactly match one of its options.",
        path: ["answerKey", "correctOption"],
      });
    }
  });

export const generatedQuizSchema = z
  .object({
    questions: z.array(generatedQuestionSchema).min(1).max(10),
  })
  .strict();
