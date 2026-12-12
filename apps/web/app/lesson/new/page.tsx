import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import type { Route } from "next";

// shortcut: Next 15.5 typed routes reject the bare path of an optional catch-all ([[...sign-in]]); drop the cast once Next types it.
const SIGN_IN = "/sign-in" as Route;

export default async function NewLessonPage({
  searchParams,
}: {
  searchParams: Promise<{ courseId?: string }>;
}) {
  const { courseId } = await searchParams;
  if (!courseId) return <div className="p-8">Missing course ID</div>;

  const user = await getOrCreateCurrentUser();
  if (!user) redirect(SIGN_IN);

  const course = await prisma.course.findFirst({
    where: { id: courseId, userId: user.id },
    select: { id: true },
  });

  if (!course) return <div className="p-8">Course not found.</div>;

  const lesson = await prisma.lesson.create({
    data: {
      courseId: course.id,
      userId: user.id,
      teachingMode: "lecture",
      explanationStyle: user.preferredStyle ?? "standard_university",
    },
  });

  redirect(`/lesson/${lesson.id}`);
}
