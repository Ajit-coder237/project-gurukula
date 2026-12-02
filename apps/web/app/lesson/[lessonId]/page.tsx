import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { LessonClient } from "@/components/LessonClient";
import { notFound, redirect } from "next/navigation";

export default async function LessonPage({
  params,
}: {
  params: Promise<{ lessonId: string }>;
}) {
  const { lessonId } = await params;
  const user = await getOrCreateCurrentUser();
  if (!user) redirect("/sign-in");

  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, userId: user.id },
    select: { id: true },
  });
  if (!lesson) notFound();

  return (
    <main className="p-6">
      <LessonClient lessonId={lesson.id} />
    </main>
  );
}
