import { LessonClient } from "@/components/LessonClient";

export default async function LessonPage({
  params
}: {
  params: Promise<{ lessonId: string }>;
}) {
  const { lessonId } = await params;

  return (
    <main className="p-6">
      <LessonClient lessonId={lessonId} />
    </main>
  );
}
