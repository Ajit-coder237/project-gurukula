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
            content: `Create a rigorous educational quiz. Return only valid JSON. Each question must have prompt, questionType, answerKey, and explanation. For MCQ, provide 3-5 distinct string options and set answerKey to { correctOption: "the exact text of one option" }. For SHORT_ANSWER, omit options and set answerKey to { acceptedAnswers: ["one or more concise accepted answers"] }. Do not add any other answerKey fields. Include a concise explanation. Do not include markdown fences.`,
          },
          {
            role: "user",
            content: `Create 3 questions for the topic: ${topicTitle}. Include a mix of MCQ and short answer questions. Title: ${payload.title}`,
          },
        ],
      }),
    );

    const generated = generatedQuizSchema.parse(
      JSON.parse(completion.choices[0]?.message?.content ?? ""),
    );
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
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Unable to generate quiz",
      },
      { status: 400 },
    );
  }
}
