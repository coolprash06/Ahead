"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { APP_NAME } from "@/lib/brand";
import { useAppState } from "@/lib/store";
import { Onboarding } from "./Onboarding";

const NAV = [
  { href: "/", label: "Study" },
  { href: "/agent", label: "Agent Lessons" },
  { href: "/twin", label: "Your Twin" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const s = useAppState();
  const onboarding = !!s && !s.onboarded;
  // The study and agent screens are wide and, on large screens, exactly one window tall (their panels scroll inside).
  const home = (path === "/" || path === "/agent") && !onboarding;
  const width = home ? "max-w-[1600px]" : "max-w-5xl";

  return (
    <div className={`flex flex-col ${home ? "min-h-full flex-1 lg:h-dvh lg:min-h-[640px] lg:flex-none" : "min-h-full flex-1"}`}>
      <header className="sticky top-0 z-10 border-b-[3px] border-black bg-[#1d1d1d] text-paper shadow-[0_4px_0_#5da130]">
        <div className={`mx-auto flex ${width} flex-wrap items-center gap-x-6 gap-y-2 px-4 ${home ? "py-2" : "py-3"}`}>
          <Link href="/" className="flex items-center gap-2 font-pixel text-sm text-gold [text-shadow:2px_2px_0_#000]">
            <span className="grid h-8 w-8 place-items-center border-[3px] border-black bg-gold text-xs text-ink shadow-[2px_2px_0_#000]">A</span>
            {APP_NAME}
          </Link>
          {!onboarding && (
            <nav className="flex flex-wrap gap-1 text-sm">
              {NAV.map((n) => {
                const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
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
          )}
          <div className="ml-auto text-xs text-[#cfc9bc]">Your twin is saved in this browser</div>
        </div>
      </header>

      <main className={`mx-auto w-full ${width} flex-1 px-4 ${home ? "py-4 lg:min-h-0" : "py-6"}`}>{onboarding ? <Onboarding /> : children}</main>
    </div>
  );
}
