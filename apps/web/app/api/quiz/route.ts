import { withChatFallback } from "@/lib/ai-provider";
import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { toStudentQuiz } from "@/lib/quiz-response";
import { generatedQuizSchema } from "@/lib/quiz-schema";

const requestSchema = z.object({
  courseId: z.string().min(1),
  topicId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(160),
});

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const payload = requestSchema.parse(await req.json());
    const course = await prisma.course.findFirst({
      where: { id: payload.courseId, userId: user.id },
      select: { id: true },
    });
    if (!course) {
      return Response.json({ error: "Course not found" }, { status: 404 });
    }

    let topicTitle = "the course's general subject";
    if (payload.topicId) {
      const topic = await prisma.topic.findFirst({
        where: { id: payload.topicId, courseId: course.id },
        select: { title: true },
      });
      if (!topic) {
        return Response.json({ error: "Topic not found" }, { status: 404 });
      }
      topicTitle = topic.title;
    }

    const completion = await withChatFallback(({ client, model }) =>
      client.chat.completions.create({
        model,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `Create a rigorous educational quiz. Return only a JSON object of the form {"questions": [...]}. Each question must have prompt, questionType, answerKey, and explanation. For MCQ, provide 3-5 distinct string options and set answerKey to { correctOption: "the exact text of one option" }. For SHORT_ANSWER, omit options and set answerKey to { acceptedAnswers: ["one or more concise accepted answers"] }. Do not add any other answerKey fields. Include a concise explanation. Do not include markdown fences.`,
          },
          {
            role: "user",
            content: `Create 3 questions for the topic: ${topicTitle}. Include a mix of MCQ and short answer questions. Title: ${payload.title}`,
          },
        ],
      }),
    );

    const generated = parseGeneratedQuiz(
      completion.choices[0]?.message?.content,
    );
    if (!generated) {
      return Response.json(
        {
          error:
            "The quiz generator returned an unusable quiz. Please try again.",
        },
        { status: 502 },
      );
    }
    const quiz = await prisma.quiz.create({
      data: {
        courseId: course.id,
        topicId: payload.topicId,
        title: payload.title,
        questions: {
          create: generated.questions.map((question, index) => ({
            prompt: question.prompt,
            questionType: question.questionType,
            options: question.options ?? undefined,
            answerKey: question.answerKey as object,
            explanation: question.explanation,
            orderIndex: index,
          })),
        },
      },
      include: {
        questions: {
          orderBy: { orderIndex: "asc" },
          select: {
            id: true,
            prompt: true,
            questionType: true,
            options: true,
            orderIndex: true,
          },
        },
      },
    });

    return Response.json(toStudentQuiz(quiz), { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ error: "Invalid quiz request" }, { status: 400 });
    }
    // Provider and database errors can carry keys or internals; keep them in the server log.
    console.error(
      "[quiz] Generation failed.",
      error instanceof Error ? error.message : error,
    );
    return Response.json(
      { error: "Unable to generate a quiz right now. Please try again." },
      { status: 502 },
    );
  }
}

/** Validates model output; some models (e.g. Gemini) return the question list without the wrapper object. */
function parseGeneratedQuiz(content: string | null | undefined) {
  try {
    const raw: unknown = JSON.parse(content ?? "");
    const parsed = generatedQuizSchema.safeParse(
      Array.isArray(raw) ? { questions: raw } : raw,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
