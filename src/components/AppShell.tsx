"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { APP_NAME } from "@/lib/brand";
import { formatShort } from "@/lib/dates";
import { advanceDay } from "@/lib/planner";
import { resetDemo, update, useAppState } from "@/lib/store";

const NAV: { href: string; label: string; also?: string }[] = [
  { href: "/", label: "Today" },
  { href: "/plan", label: "Plan" },
  { href: "/subjects", label: "Subjects", also: "/course" },
  { href: "/twin", label: "Your Twin" },
  { href: "/upload", label: "Add course" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const s = useAppState();

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="sticky top-0 z-10 border-b border-zinc-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center gap-6 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-zinc-900 text-sm text-white">A</span>
            {APP_NAME}
          </Link>
          <nav className="flex gap-1 text-sm">
            {NAV.map((n) => {
              const active = n.href === "/" ? path === "/" : path.startsWith(n.href) || (!!n.also && path.startsWith(n.also));
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`rounded-md px-3 py-1.5 ${active ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}
                >
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto text-xs text-zinc-500">Your data stays in this browser</div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>

      {s && (
        <footer className="border-t border-zinc-200 bg-white">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-2 text-xs text-zinc-500">
            <span>
              {s.isDemo ? "Demo student" : s.profile.name} · clock: <strong className="text-zinc-700">{formatShort(s.today)}</strong>
            </span>
            <button
              onClick={() => update(advanceDay)}
              className="rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-100"
              title="Move the clock forward one day. Anything not done today counts as missed and the plan reshuffles."
            >
              Skip to next day →
            </button>
            <button onClick={resetDemo} className="rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-100">
              Reset demo
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
