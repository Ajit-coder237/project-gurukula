import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function NewLessonPage({
  searchParams,
}: {
  searchParams: Promise<{ courseId?: string }>;
}) {
  const { courseId } = await searchParams;
  if (!courseId) return <div className="p-8">Missing course ID</div>;

  const user = await getOrCreateCurrentUser();
  if (!user) redirect("/sign-in");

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
