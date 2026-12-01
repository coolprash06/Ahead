"use client";

import { addDays, formatDayMonth, formatShort, rangeDays, startOfWeek } from "@/lib/dates";
import { effectiveHours, personalFactor } from "@/lib/personal";
import { capacityOn, replan, tasksOn } from "@/lib/planner";
import { update, useAppState } from "@/lib/store";
import type { AppState } from "@/lib/types";
import { twinAdjustments } from "@/lib/tune";
import Link from "next/link";
import { CrunchStrip } from "./CrunchStrip";
import { Card, CourseChip, factorText, hours, Loading, mergeChunks, SectionTitle } from "./ui";
import { useState } from "react";

const WEEKS = 4;

export function PlanView() {
  const s = useAppState();
  if (!s) return <Loading />;

  const f = personalFactor(s);
  const aById = new Map(s.assessments.map((a) => [a.id, a]));
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  const week0 = startOfWeek(s.today);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">Your plan</h1>
        <p className="text-sm text-zinc-500" title="Rebuilt automatically every time you finish, skip or miss something.">
          Auto-rebuilt · hours include your {factorText(f.factor)} pace factor
        </p>
      </div>

      <CrunchStrip s={s} />

      <TunedCard s={s} />

      <TbaCard s={s} />

      {Array.from({ length: WEEKS }, (_, w) => {
        const start = addDays(week0, w * 7);
        const days = rangeDays(start, addDays(start, 6));
        return (
          <Card key={start}>
            <h2 className="mb-3 font-pixel text-xs">
              Week of {formatDayMonth(start)}
              {w === 0 && <span className="ml-2 border-2 border-black bg-gold px-1 font-sans text-xs font-bold">this week</span>}
            </h2>
            <div className="grid gap-2 sm:grid-cols-7">
              {days.map((d) => {
                const past = d < s.today;
                const ts = tasksOn(s, d);
                const due = s.assessments.filter((a) => a.date === d);
                const h = ts.reduce((x, t) => x + effectiveHours(t, f), 0);
                return (
                  <div
                    key={d}
                    className={`min-h-28 border-2 p-2 text-xs ${
                      d === s.today ? "border-black bg-amber-50 shadow-[3px_3px_0_#000]" : "border-black/30 bg-white"
                    } ${past ? "opacity-40" : ""}`}
                  >
                    <div className="mb-1.5 border-b-2 border-black/15 pb-1">
                      <div className="font-semibold">{formatShort(d).slice(0, 6)}</div>
                      {!past && (
                        <div className={`tabular-nums ${h > capacityOn(s, d) + 0.25 ? "font-semibold text-red-700" : "text-zinc-500"}`}>
                          {hours(h)} / {hours(capacityOn(s, d))}
                        </div>
                      )}
                    </div>
                    {due.map((a) => (
                      <div key={a.id} className="mb-1 rounded bg-zinc-900 px-1.5 py-0.5 text-[11px] text-white" title={`${a.weightage}% of grade`}>
                        {a.kind === "assignment" || a.kind === "project" || a.kind === "lab" ? "Due" : "Exam"}: {a.name.split(":")[0]} ({cById.get(a.courseId)!.code})
                      </div>
                    ))}
                    <ul className="space-y-1">
                      {mergeChunks(ts, (t) => effectiveHours(t, f)).map(({ key, task: t, hours: hh, part }) => {
                        const c = cById.get(aById.get(t.assessmentId)!.courseId)!;
                        return (
                          <li key={key} className="leading-tight">
                            <CourseChip course={c} /> <span className="text-zinc-700">{t.title}</span>
                            {part && <span className="ml-1 border border-black bg-zinc-100 px-1 text-[11px] font-semibold tabular-nums" title={`Part ${part} of this step`}>{part}</span>}{" "}
                            <span className="text-zinc-500">{hours(hh)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

/** What the twin changed in this plan: one short chip per rule, the reason on click (lib/tune.ts). */
function TunedCard({ s }: { s: AppState }) {
  const [open, setOpen] = useState<number | null>(null);
  const adj = twinAdjustments(s);
  if (!adj.length) return null;
  return (
    <Card>
      <SectionTitle icon="shield" right={<Link href="/twin" className="btn btn-sm">change what Ahead knows →</Link>}>
        Tuned to your twin
      </SectionTitle>
      <div className="flex flex-wrap gap-2">
        {adj.flatMap((a, i) =>
          (a.chips ?? [a.title]).map((c) => (
            <button key={`${i}-${c}`} type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className={`btn btn-sm ${open === i ? "btn-gold" : ""}`}>
              {c}
            </button>
          )),
        )}
      </div>
      {open != null && adj[open] && (
        <p className="mt-2 border-2 border-black bg-white p-2 text-sm text-zinc-700">
          <strong>{adj[open]!.title}.</strong> {adj[open]!.text}
        </p>
      )}
    </Card>
  );
}

/** Assessments whose date the handout left TBA: shown, never guessed, settable once announced. */
function TbaCard({ s }: { s: AppState }) {
  const tba = s.assessments.filter((a) => a.dateStatus === "tba");
  if (tba.length === 0) return null;
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  const setDate = (id: string, date: string) =>
    update((x) => replan({ ...x, assessments: x.assessments.map((a) => (a.id === id ? { ...a, date, dateStatus: "fixed" as const } : a)) }));
  return (
    <Card>
      <h2 className="font-pixel text-xs">Dates still TBA</h2>
      <p className="mb-3 text-xs text-zinc-500">The handout didn&apos;t give a date, so these aren&apos;t planned yet. Add the date once it&apos;s announced.</p>
      <ul className="space-y-2 text-sm">
        {tba.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            <CourseChip course={cById.get(a.courseId)!} />
            <span>
              {a.name} <span className="text-zinc-400">· {a.weightage}%</span>
            </span>
            <input
              type="date"
              min={s.today}
              onChange={(e) => e.target.value >= s.today && setDate(a.id, e.target.value)}
              className="ml-auto rounded border border-zinc-300 px-2 py-0.5 text-xs"
              aria-label={`Date for ${a.name}`}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}
