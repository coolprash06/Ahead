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
      <header className="sticky top-0 z-10 border-b-[3px] border-black bg-[#1d1d1d] text-paper shadow-[0_4px_0_#5da130]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 font-pixel text-sm text-gold [text-shadow:2px_2px_0_#000]">
            <span className="grid h-8 w-8 place-items-center border-[3px] border-black bg-gold text-xs text-ink shadow-[2px_2px_0_#000]">A</span>
            {APP_NAME}
          </Link>
          <nav className="flex flex-wrap gap-1 text-sm">
            {NAV.map((n) => {
              const active = n.href === "/" ? path === "/" : path.startsWith(n.href) || (!!n.also && path.startsWith(n.also));
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`rounded px-3 py-1.5 ${active ? "border-2 border-black bg-gold font-bold text-ink shadow-[2px_2px_0_#000]" : "border-2 border-transparent font-medium text-[#e6e0d3] hover:border-black hover:bg-white/10"}`}
                >
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto text-xs text-[#cfc9bc]">Your data stays in this browser</div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>

      {s && (
        <footer className="border-t-[3px] border-black bg-[#1d1d1d] text-[#e6e0d3]">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-2 text-xs text-[#cfc9bc]">
            <span>
              {s.isDemo ? "Demo student" : s.profile.name} · clock: <strong className="text-paper">{formatShort(s.today)}</strong>
            </span>
            <button
              onClick={() => update(advanceDay)}
              className="btn btn-sm"
              title="Move the clock forward one day. Anything not done today counts as missed and the plan reshuffles."
            >
              Skip to next day →
            </button>
            <button onClick={resetDemo} className="btn btn-sm">
              Reset demo
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
