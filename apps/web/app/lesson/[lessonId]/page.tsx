import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  LessonClient,
  type LessonConversationMessage,
} from "@/components/LessonClient";
import { notFound, redirect } from "next/navigation";
import type { Route } from "next";

// shortcut: Next 15.5 typed routes reject the bare path of an optional catch-all ([[...sign-in]]); drop the cast once Next types it.
const SIGN_IN = "/sign-in" as Route;

const sourceCitationsSchema = z.array(
  z.object({
    chunkId: z.string(),
    materialId: z.string(),
    title: z.string(),
    snippet: z.string(),
    pageNumber: z.number().int().positive().optional(),
    slideNumber: z.number().int().positive().optional(),
    sectionLabel: z.string().optional(),
  }),
);

export default async function LessonPage({
  params,
}: {
  params: Promise<{ lessonId: string }>;
}) {
  const { lessonId } = await params;
  const user = await getOrCreateCurrentUser();
  if (!user) redirect(SIGN_IN);

  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, userId: user.id },
    select: {
      id: true,
      courseId: true,
      topicId: true,
    },
  });
  if (!lesson) notFound();

  const topic = lesson.topicId
    ? await prisma.topic.findFirst({
        where: { id: lesson.topicId, courseId: lesson.courseId },
        select: { title: true },
      })
    : null;

  const storedMessages = await prisma.lessonMessage.findMany({
    where: { lessonId: lesson.id, role: { in: ["STUDENT", "TUTOR"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 40,
    select: {
      id: true,
      role: true,
      content: true,
      citations: true,
      createdAt: true,
    },
  });

  const initialMessages: LessonConversationMessage[] = storedMessages
    .reverse()
    .map((message) => {
      const parsedCitations = sourceCitationsSchema.safeParse(
        message.citations,
      );
      return {
        id: message.id,
        role: message.role as "STUDENT" | "TUTOR",
        content: message.content,
        citations: parsedCitations.success ? parsedCitations.data : [],
        createdAt: message.createdAt.toISOString(),
      };
    });

  return (
    <main className="p-6">
      <LessonClient lessonId={lesson.id} courseId={lesson.courseId} topicId={lesson.topicId} topicTitle={topic?.title ?? "Course revision"} initialMessages={initialMessages} />
    </main>
  );
}
