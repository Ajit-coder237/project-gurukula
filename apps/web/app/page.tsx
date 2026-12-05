import Link from "next/link";
import { getOrCreateCurrentUser } from "@/lib/auth";

export default async function HomePage() {
  const user = await getOrCreateCurrentUser();

  return (
    <main className="mx-auto max-w-6xl p-8">
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-300">
        Your learning companion
      </p>
      <h1 className="mt-3 text-4xl font-semibold">Gurukula</h1>
      <p className="mt-3 max-w-2xl text-slate-300">
        A grounded AI teacher that explains concepts, checks understanding, and
        teaches visually on an interactive whiteboard.
      </p>
      <div className="mt-8 flex flex-wrap items-center gap-3">
        {user ? (
          <>
            <span className="mr-2 text-sm text-slate-400">
              Welcome{user.name ? `, ${user.name}` : " back"}
            </span>
            <Link
              href="/courses/new"
              className="rounded bg-brand-500 px-4 py-2 font-medium text-white"
            >
              Create course
            </Link>
          </>
        ) : (
          <>
            <a
              href="/sign-in"
              className="rounded border border-slate-700 px-4 py-2 font-medium"
            >
              Sign in
            </a>
            <a
              href="/sign-up"
              className="rounded bg-brand-500 px-4 py-2 font-medium text-white"
            >
              Create account
            </a>
          </>
        )}
      </div>
    </main>
  );
}
