import OpenAI from "openai";
import { z } from "zod";
import { buildTutorSystemPrompt } from "@tutoros/ai";
import { prisma } from "@tutoros/db/client";
import { retrieveCourseContext } from "@tutoros/db/retrieval";
import type { TutorResponsePayload, WhiteboardCommand } from "@tutoros/types";
import { whiteboardCommandSchema } from "@/lib/whiteboard/commands";
import { createQueryEmbedding } from "@/lib/ingestion/embeddings";
import type { TutorHistoryMessage } from "@/lib/conversation-history";

const tutorOutputSchema = z
  .object({
    answer: z.string().trim().min(1),
    checkForUnderstanding: z.string().trim().min(1),
    practiceTask: z.string().trim().min(1),
    whiteboardActions: z.array(z.unknown()).max(8),
  })
  .strict();

const whiteboardCommandTypes = [
  "write_text",
  "draw_arrow",
  "draw_box",
  "draw_graph_axes",
  "plot_points",
  "connect_concepts",
  "clear_region",
  "highlight_region",
  "show_formula",
] as const;

export async function tutorRespond(input: {
  lessonId: string;
  message: string;
  teachingMode:
    | "lecture"
    | "socratic"
    | "problem_solving"
    | "quiz"
    | "revision"
    | "exam_prep";
  explanationStyle:
    | "simple"
    | "standard_university"
    | "exam_focused"
    | "intuitive"
    | "formal_proof";
  conversationHistory?: TutorHistoryMessage[];
}): Promise<TutorResponsePayload> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("The tutor service is not configured");

  const lesson = await prisma.lesson.findUnique({
    where: { id: input.lessonId },
  });
  if (!lesson) throw new Error("Lesson not found");

  let queryEmbedding: number[] | undefined;
  try {
    queryEmbedding = await createQueryEmbedding(input.message);
  } catch (error) {
    // Keep teaching available during an embeddings outage. Retrieval falls
    // back to course-scoped PostgreSQL full-text search for this request.
    console.warn(
      "[tutor-retrieval] Query embedding failed; using lexical search.",
      error instanceof Error ? error.message : "Unknown embedding error",
    );
  }

  const contexts = await retrieveCourseContext(
    lesson.courseId,
    input.message,
    5,
    queryEmbedding,
  );
  const contextText = contexts
    .map(
      (context, index) =>
        `[${index + 1}] (${context.chunkId}) ${context.title}${context.pageNumber ? `, page ${context.pageNumber}` : ""}${context.slideNumber ? `, slide ${context.slideNumber}` : ""}: ${context.snippet}`,
    )
    .join("\n");

  const conversation = (input.conversationHistory ?? [])
    .slice(-12)
    .map((turn) => ({
      role: turn.role,
      content: turn.content.slice(0, 4_000),
    }));

  const client = new OpenAI({ apiKey });
  const response = await client.responses.create({
    model: "gpt-4.1-mini",
    input: [
      {
        role: "system",
        content: buildTutorSystemPrompt(
          input.teachingMode,
          input.explanationStyle,
        ),
      },
      ...conversation,
      {
        role: "user",
        content: `Course evidence retrieved for this question:\n${contextText || "(No course evidence was retrieved.)"}\n\nCurrent student message: ${input.message}`,
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "tutor_response",
        strict: false,
        schema: {
          type: "object",
          properties: {
            answer: { type: "string" },
            checkForUnderstanding: { type: "string" },
            practiceTask: { type: "string" },
            whiteboardActions: {
              type: "array",
              maxItems: 8,
              items: {
                type: "object",
                properties: {
                  version: { type: "integer", enum: [1] },
                  type: { type: "string", enum: whiteboardCommandTypes },
                  payload: { type: "object", additionalProperties: true },
                },
                required: ["version", "type", "payload"],
                additionalProperties: false,
              },
            },
          },
          required: [
            "answer",
            "checkForUnderstanding",
            "practiceTask",
            "whiteboardActions",
          ],
          additionalProperties: false,
        },
      },
    },
  });

  if (!response.output_text) {
    throw new Error("The tutor returned an empty response");
  }

  const parsed = tutorOutputSchema.parse(JSON.parse(response.output_text));
  const whiteboardActions: WhiteboardCommand[] = parsed.whiteboardActions
    .flatMap((action) => {
      const validated = whiteboardCommandSchema.safeParse(action);
      return validated.success ? [validated.data as WhiteboardCommand] : [];
    })
    .slice(0, 6);

  // Mastery remains evidence-driven work in progress. Do not award mastery
  // merely because a student sent a message; a future assessment flow will
  // supply verified evidence to the mastery service.

  return {
    answer: parsed.answer,
    checkForUnderstanding: parsed.checkForUnderstanding,
    practiceTask: parsed.practiceTask,
    whiteboardActions,
    citations: contexts.map((context) => ({
      chunkId: context.chunkId,
      materialId: context.materialId,
      title: context.title,
      snippet: context.snippet,
      ...(context.pageNumber ? { pageNumber: context.pageNumber } : {}),
      ...(context.slideNumber ? { slideNumber: context.slideNumber } : {}),
      ...(context.sectionLabel ? { sectionLabel: context.sectionLabel } : {}),
    })),
  };
}
