"use client";

import { useState } from "react";
import { addDays, formatShort, parseISO, relativeDay } from "@/lib/dates";
import { effectiveHours, personalFactor, type PersonalFactor } from "@/lib/personal";
import { capacityOn, completeTask, deferTask, doneOn, isProjectedLate, reopenTask, tasksOn } from "@/lib/planner";
import { update, useAppState } from "@/lib/store";
import type { AppState, Assessment, Course, Task } from "@/lib/types";
import { RiskPanel } from "./RiskPanel";
import { Badge, Card, CourseChip, factorText, hours, Loading, mergeChunks, shortName } from "./ui";

const LONG_DATE = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

export function TodayView() {
  const s = useAppState();
  if (!s) return <Loading />;

  const f = personalFactor(s);
  const aById = new Map(s.assessments.map((a) => [a.id, a]));
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  // With a known best study time, the hardest task (most pushed back, then longest) goes first.
  const today = s.twin?.behaviour.preferredStudyTime
    ? [...tasksOn(s, s.today)].sort((x, y) => y.deferCount - x.deferCount || y.estHours - x.estHours)
    : tasksOn(s, s.today);
  const done = doneOn(s, s.today);
  const planned = today.reduce((x, t) => x + effectiveHours(t, f), 0);
  const budget = capacityOn(s, s.today);

  return (
    <div className="space-y-6">
      <p className="text-sm text-zinc-500">{LONG_DATE.format(parseISO(s.today))}</p>
      <RiskPanel s={s} />
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Do this today</h1>

        <Card>
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="font-medium">
              {today.length === 0 ? "Nothing left for today" : `${today.length} task${today.length > 1 ? "s" : ""} · about ${hours(planned)}`}
            </h2>
            <span className="text-xs text-zinc-500">your budget today: {hours(budget)}</span>
          </div>
          {today.length === 0 ? (
            <p className="text-sm text-zinc-500">
              {done.length > 0 ? "Everything planned for today is done. Rest, or get ahead from the list on the right." : "No study time is planned for today."}
            </p>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {today.map((t) => (
                <TaskRow key={t.id} s={s} t={t} a={aById.get(t.assessmentId)!} c={cById.get(aById.get(t.assessmentId)!.courseId)!} f={f} />
              ))}
            </ul>
          )}
        </Card>

        {done.length > 0 && (
          <Card>
            <h2 className="mb-3 font-medium">Done today</h2>
            <ul className="space-y-2">
              {done.map((t) => {
                const a = aById.get(t.assessmentId)!;
                return (
                  <li key={t.id} className="flex items-center gap-3 text-sm">
                    <span className="text-emerald-600">✓</span>
                    <CourseChip course={cById.get(a.courseId)!} />
                    <span className="text-zinc-500 line-through">{t.title}</span>
                    <span className="text-xs text-zinc-400">{hours(t.actualHours ?? 0)}</span>
                    <button onClick={() => update((x) => reopenTask(x, t.id))} className="ml-auto text-xs text-zinc-500 underline hover:text-zinc-800">
                      undo
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>

      <aside className="space-y-6">
        <ComingUp s={s} f={f} aById={aById} cById={cById} />
        <Card className="bg-zinc-50">
          <h3 className="mb-1 text-sm font-medium">Calibrated to you</h3>
          <p className="text-sm text-zinc-600">{f.reason}</p>
        </Card>
      </aside>
    </div>
    </div>
  );
}

function TaskRow({ s, t, a, c, f }: { s: AppState; t: Task; a: Assessment; c: Course; f: PersonalFactor }) {
  const eff = effectiveHours(t, f);
  const [logging, setLogging] = useState(false);
  const [spent, setSpent] = useState(Math.round(eff * 2) / 2);
  const late = isProjectedLate(t, a);

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <CourseChip course={c} />
            <span className="font-medium">{t.title}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span>{a.name}</span>
            <span>·</span>
            <span>
              {a.kind === "assignment" || a.kind === "project" || a.kind === "lab" ? "due" : "on"} {relativeDay(s.today, a.date)} ({formatShort(a.date)})
            </span>
            <span>·</span>
            <span>{a.weightage}% of grade</span>
            {t.deferCount >= 2 && (
              <Badge tone="red" title="Pushing the same task again and again is the strongest early sign of a late submission.">
                pushed {t.deferCount}×
              </Badge>
            )}
            {t.deferCount === 1 && <Badge tone="amber">pushed once</Badge>}
            {late && <Badge tone="red">past deadline at current plan</Badge>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm tabular-nums text-zinc-500" title={`Estimate ${hours(t.estHours)} × your ${factorText(f.factor)} factor`}>
            ~{hours(eff)}
          </span>
          {!logging && (
            <>
              <button
                onClick={() => update((x) => deferTask(x, t.id))}
                className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-50"
              >
                Not today
              </button>
              <button onClick={() => setLogging(true)} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700">
                Done
              </button>
            </>
          )}
        </div>
      </div>
      {logging && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 p-3 text-sm">
          <span className="text-zinc-600">How long did it take?</span>
          {[0.5, 0.75, 1, 1.5].map((m) => {
            const v = Math.max(0.5, Math.round(eff * m * 2) / 2);
            return (
              <button
                key={m}
                onClick={() => setSpent(v)}
                className={`rounded-md px-2.5 py-1 tabular-nums ${spent === v ? "bg-zinc-900 text-white" : "bg-white ring-1 ring-zinc-300"}`}
              >
                {hours(v)}
              </button>
            );
          })}
          <input
            type="number"
            min={0.25}
            step={0.25}
            value={spent}
            onChange={(e) => setSpent(Number(e.target.value))}
            className="w-16 rounded-md bg-white px-2 py-1 ring-1 ring-zinc-300"
            aria-label="Hours spent"
          />
          <button
            onClick={() => update((x) => completeTask(x, t.id, spent > 0 ? spent : eff, new Date().getHours()))}
            className="ml-auto rounded-md bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-700"
          >
            Save
          </button>
          <button onClick={() => setLogging(false)} className="text-zinc-500 underline">
            cancel
          </button>
        </div>
      )}
    </li>
  );
}

function ComingUp({
  s,
  f,
  aById,
  cById,
}: {
  s: AppState;
  f: PersonalFactor;
  aById: Map<string, Assessment>;
  cById: Map<string, Course>;
}) {
  const days = Array.from({ length: 6 }, (_, i) => addDays(s.today, i + 1));
  return (
    <Card>
      <h3 className="mb-3 text-sm font-medium">Coming up</h3>
      <ol className="space-y-3">
        {days.map((d) => {
          const ts = tasksOn(s, d);
          const h = ts.reduce((x, t) => x + effectiveHours(t, f), 0);
          const cap = capacityOn(s, d);
          return (
            <li key={d}>
              <div className="flex justify-between text-xs">
                <span className="font-medium text-zinc-700">{formatShort(d)}</span>
                <span className={h > cap + 0.25 ? "text-red-600" : "text-zinc-400"}>
                  {hours(h)} / {hours(cap)}
                </span>
              </div>
              {h > cap + 0.25 && (
                <p className="text-[11px] text-red-600">
                  {ts.length === 1
                    ? `This one task is longer than the day's ${hours(cap)} budget. Do it in one sitting or split it.`
                    : `Over budget: you've already worked today or added hours by hand.`}
                </p>
              )}
              {ts.length === 0 ? (
                <p className="text-xs text-zinc-400">free</p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {mergeChunks(ts, (t) => effectiveHours(t, f)).map(({ key, task: t, hours: hh }) => {
                    const a = aById.get(t.assessmentId)!;
                    const c = cById.get(a.courseId)!;
                    return (
                      <li key={key} className="flex items-center gap-1.5 text-xs text-zinc-600">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                        <span className="min-w-0 flex-1 truncate" title={t.title}>
                          <span className="font-medium" style={{ color: c.color }}>{shortName(c)}</span> {t.title}
                        </span>
                        <span className="shrink-0 tabular-nums text-zinc-400">{hours(hh)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
