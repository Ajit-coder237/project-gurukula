import Link from "next/link";
import type { Route } from "next";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";

const label = (value: string) =>
  value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");

export default async function HomePage() {
  const user = await getOrCreateCurrentUser();

  if (!user) {
    return (
      <main className="mx-auto max-w-6xl px-6 py-16">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-300">
          Your learning companion
        </p>
        <h1 className="mt-3 text-4xl font-semibold">Gurukula</h1>
        <p className="mt-3 max-w-2xl text-slate-300">
          A grounded AI teacher that explains concepts, checks understanding, and
          teaches visually on an interactive whiteboard.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <a href="/sign-in" className="rounded-lg border border-slate-700 px-4 py-2 font-medium hover:bg-slate-800">
            Sign in
          </a>
          <a href="/sign-up" className="rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400">
            Create account
          </a>
        </div>
      </main>
    );
  }

  const courses = await prisma.course.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: {
      id: true,
      title: true,
      level: true,
      learningGoal: true,
      progressPct: true,
      _count: { select: { materials: true, lessons: true } },
    },
  });

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">
            Welcome{user.name ? `, ${user.name}` : " back"}
          </p>
          <h1 className="mt-1 text-3xl font-semibold">Your courses</h1>
        </div>
        <Link
          href="/courses/new"
          className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-400"
        >
          + New course
        </Link>
      </header>

      {courses.length === 0 ? (
        <div className="mt-10 rounded-2xl border border-dashed border-slate-700 p-10 text-center">
          <h2 className="text-lg font-semibold">No courses yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">
            Create a course, upload its syllabus or notes, and your teacher will
            explain it on the whiteboard and out loud.
          </p>
          <Link
            href="/courses/new"
            className="mt-5 inline-block rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-400"
          >
            Create your first course
          </Link>
        </div>
      ) : (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {courses.map((course) => (
            <li key={course.id}>
              <Link
                href={`/courses/${course.id}` as Route}
                className="block h-full rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-brand-400/60 hover:bg-slate-900"
              >
                <h2 className="font-semibold text-slate-100">{course.title}</h2>
                <p className="mt-1 text-xs text-slate-400">
                  {label(course.level)} · {label(course.learningGoal)}
                </p>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-brand-400"
                    style={{ width: `${Math.round(course.progressPct)}%` }}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  {course._count.materials === 0
                    ? "No materials yet — add a syllabus"
                    : `${course._count.materials} material${course._count.materials === 1 ? "" : "s"}`}
                  {" · "}
                  {course._count.lessons} lesson{course._count.lessons === 1 ? "" : "s"}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
