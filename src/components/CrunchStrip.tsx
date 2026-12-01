"use client";

import { weekLoads } from "@/lib/crunch";
import { formatDayMonth, formatShort } from "@/lib/dates";
import type { AppState } from "@/lib/types";
import { Card, hours, shortName } from "./ui";

/** Crunch forecast: hours due per week vs study time, next 8 weeks. */
export function CrunchStrip({ s }: { s: AppState }) {
  const weeks = weekLoads(s, 8);
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  const max = Math.max(1.2, ...weeks.map((w) => (Number.isFinite(w.load) ? w.load : 0)));

  return (
    <Card>
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="font-pixel text-xs">Crunch forecast</h2>
        <span className="text-xs text-zinc-500">hours of work due each week vs your study time that week</span>
      </div>
      <div className="grid grid-cols-8 gap-2">
        {weeks.map((w) => {
          const load = Number.isFinite(w.load) ? w.load : max;
          const pct = Math.round(load * 100);
          const color = w.isCrunch ? (load > 1 ? "bg-red-500" : "bg-amber-500") : load > 0 ? "bg-emerald-500" : "bg-zinc-200";
          return (
            <div
              key={w.start}
              className="flex flex-col"
              title={`${w.due.length} due · ${hours(w.demand)} needed · ${hours(w.capacity)} available${w.latestStart ? ` · start by ${formatShort(w.latestStart)}` : ""}`}
            >
              <div className="relative flex h-24 items-end rounded-md bg-zinc-50">
                <div className="pointer-events-none absolute inset-x-0 z-10 border-t-[3px] border-dashed border-black" style={{ bottom: `${(1 / max) * 100}%` }} />
                <div className={`w-full rounded-md ${color}`} style={{ height: `${Math.max(3, (load / max) * 100)}%` }} />
              </div>
              <div className="mt-1 text-center text-xs font-medium">{formatDayMonth(w.start)}</div>
              <div className={`text-center text-[11px] ${w.isCrunch ? "font-semibold text-red-600" : "text-zinc-400"}`}>
                {w.due.length > 0 ? `${pct}% · ${w.due.length} due` : "—"}
              </div>
              <div className="mt-0.5 space-y-0.5">
                {w.due.map((a) => {
                  const c = cById.get(a.courseId)!;
                  return (
                    <div key={a.id} className="truncate text-center text-[10px]" style={{ color: c.color }}>
                      {shortName(c)} {a.name.split(":")[0]}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-zinc-500"><strong className="text-zinc-800">Black dashed line = 100% of your study time.</strong> Red weeks need more hours than you have: their work has to start the week before.</p>
    </Card>
  );
}
