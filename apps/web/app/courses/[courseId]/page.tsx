import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { CourseMaterialsUpload } from "@/components/CourseMaterialsUpload";
import Link from "next/link";

function formatFileSize(bytes: number | null) {
  if (bytes === null) return "Imported text";
  if (bytes < 1024) return bytes + " B";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

export default async function CoursePage({
  params,
}: {
  params: Promise<{ courseId: string }>;
}) {
  const { courseId } = await params;
  const user = await getOrCreateCurrentUser();

  if (!user) return <div className="p-8">Course not found.</div>;

  const course = await prisma.course.findFirst({
    where: { id: courseId, userId: user.id },
    include: {
      modules: { include: { topics: true } },
      recommendations: true,
      materials: {
        orderBy: { createdAt: "desc" },
        include: { _count: { select: { chunks: true } } },
      },
    },
  });

  // Use the same response for missing and non-owned courses to avoid exposing
  // whether another user's course ID exists.
  if (!course) return <div className="p-8">Course not found.</div>;

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-8">
      <header>
        <Link href="/" className="text-sm text-slate-400 hover:text-slate-200">
          ← Your courses
        </Link>
        <h1 className="mt-3 text-3xl font-semibold">{course.title}</h1>
        <p className="mt-1 text-slate-300">
          Progress {Math.round(course.progressPct)}%
        </p>
      </header>

      <CourseMaterialsUpload courseId={course.id} />

      <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <h2 className="text-lg font-semibold">Uploaded materials</h2>
        {course.materials.length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">
            No materials yet. Upload a syllabus, book, notes, or slides to
            ground this course’s tutor.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-800">
            {course.materials.map((material) => (
              <li
                key={material.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">
                    {material.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {material.materialType.replaceAll("_", " ").toLowerCase()} ·{" "}
                    {formatFileSize(material.fileSize)} ·{" "}
                    {material._count.chunks} chunks
                  </p>
                  {material.ingestionStatus === "FAILED" &&
                  material.ingestionError ? (
                    <p className="mt-1 text-xs text-red-300">
                      {material.ingestionError}
                    </p>
                  ) : null}
                </div>
                <span
                  className={
                    material.ingestionStatus === "COMPLETED"
                      ? "rounded-full bg-emerald-950 px-2.5 py-1 text-xs text-emerald-300"
                      : material.ingestionStatus === "FAILED"
                        ? "rounded-full bg-red-950 px-2.5 py-1 text-xs text-red-300"
                        : "rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-300"
                  }
                >
                  {material.ingestionStatus.toLowerCase()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-slate-800 p-4">
          <h2 className="font-semibold">Modules & topics</h2>
          {course.modules.map((module) => (
            <div key={module.id} className="mt-3">
              <h3 className="text-slate-200">{module.title}</h3>
              <ul className="list-disc pl-5 text-sm text-slate-400">
                {module.topics.map((topic) => (
                  <li key={topic.id}>{topic.title}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-slate-800 p-4">
          <h2 className="font-semibold">Recommendations</h2>
          <ul className="mt-3 space-y-2 text-sm text-slate-300">
            {course.recommendations.map((recommendation) => (
              <li key={recommendation.id}>{recommendation.reason}</li>
            ))}
          </ul>
          <Link
            href={`/lesson/new?courseId=${course.id}`}
            className="mt-4 inline-block rounded bg-brand-500 px-4 py-2"
          >
            Start lesson
          </Link>
        </div>
      </section>
    </main>
  );
}
