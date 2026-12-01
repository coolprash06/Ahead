"use client";

import { useState } from "react";
import { assessRisks } from "@/lib/risk";
import { addDays, formatShort, parseISO, relativeDay } from "@/lib/dates";
import { effectiveHours, personalFactor, type PersonalFactor } from "@/lib/personal";
import { capacityOn, completeTask, deferTask, doneOn, isProjectedLate, reopenTask, tasksOn } from "@/lib/planner";
import { update, useAppState } from "@/lib/store";
import type { AppState, Assessment, Course, Task } from "@/lib/types";
import { RiskPanel } from "./RiskPanel";
import { Badge, Card, CourseChip, factorText, hours, InventorySlot, Loading, mergeChunks, PageTitle, SectionTitle, SegmentedBar, shortAssessment, shortName } from "./ui";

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

  const top = assessRisks(s)
    .filter((r) => r.assessment.date >= s.today)
    .sort((x, y) => y.probability - x.probability)[0];
  const riskPct = Math.round((top?.probability ?? 0) * 100);
  const topCourse = top ? cById.get(top.assessment.courseId) : undefined;
  const topLabel = top && topCourse ? `${shortName(topCourse)} ${shortAssessment(top.assessment.name, true)}` : "nothing due";
  const doneHours = done.reduce((x, t) => x + (t.actualHours ?? 0), 0);

  return (
    <div className="space-y-5">
      <PageTitle sub={LONG_DATE.format(parseISO(s.today))}>Do this today</PageTitle>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <InventorySlot icon="clock" value={hours(planned)} label="hours left today" title={`Your study budget today: ${hours(budget)}`} />
        <InventorySlot icon="check" value={hours(doneHours)} label="hours done today" tone={doneHours > 0 ? "good" : "plain"} />
        <InventorySlot icon="hourglass" value={today.length} label="tasks left" />
        <InventorySlot
          icon="flame"
          value={`${riskPct}%`}
          label={`${topLabel} · ${top && !["assignment", "project", "lab"].includes(top.assessment.kind) ? "under-prep" : "late"} risk`}
          title={top ? `Highest single risk: ${top.assessment.name}. (Early warning below counts marks at risk per course.)` : undefined}
          tone={riskPct >= 50 ? "danger" : riskPct >= 25 ? "warn" : "good"}
        />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_280px]">
        <div className="space-y-5">
          {today.length === 0 ? (
            <Card>
              <p className="text-sm">{done.length > 0 ? "Everything planned for today is done. Rest, or get ahead from Coming up." : "No study time is planned for today."}</p>
            </Card>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {today.map((t) => (
                <TaskTile key={t.id} s={s} t={t} a={aById.get(t.assessmentId)!} c={cById.get(aById.get(t.assessmentId)!.courseId)!} f={f} />
              ))}
            </ul>
          )}

          {done.length > 0 && (
            <Card>
              <SectionTitle icon="check">Done today</SectionTitle>
              <ul className="flex flex-wrap gap-2">
                {done.map((t) => {
                  const a = aById.get(t.assessmentId)!;
                  return (
                    <li key={t.id} className="flex max-w-full items-center gap-2 border-2 border-black bg-emerald-50 px-2 py-1 text-sm">
                      <CourseChip course={cById.get(a.courseId)!} />
                      <span className="truncate text-zinc-600 line-through" title={t.title}>
                        {t.title}
                      </span>
                      <span className="font-pixel text-[10px]">{hours(t.actualHours ?? 0)}</span>
                      <button type="button" onClick={() => update((x) => reopenTask(x, t.id))} className="btn btn-sm">
                        undo
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          <RiskPanel s={s} />
        </div>

        <aside className="space-y-5">
          <ComingUp s={s} f={f} aById={aById} cById={cById} />
          <PaceSlot reason={f.reason} factor={f.factor} />
        </aside>
      </div>
    </div>
  );
}

function PaceSlot({ reason, factor }: { reason: string; factor: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <InventorySlot icon="hourglass" value={factorText(factor)} label="your pace vs estimates" tone="info" onClick={() => setOpen(!open)} active={open} className="w-full" />
      {open && <p className="mt-2 border-2 border-black bg-paper p-2 text-sm text-ink">{reason}</p>}
    </div>
  );
}

function TaskTile({ s, t, a, c, f }: { s: AppState; t: Task; a: Assessment; c: Course; f: PersonalFactor }) {
  const eff = effectiveHours(t, f);
  const [logging, setLogging] = useState(false);
  const [spent, setSpent] = useState(Math.round(eff * 2) / 2);
  const late = isProjectedLate(t, a);

  return (
    <li className="panel flex flex-col p-3">
      <div className="flex items-start gap-2">
        <CourseChip course={c} />
        <span className="ml-auto font-pixel text-xs tabular-nums" title={`Estimate ${hours(t.estHours)} × your ${factorText(f.factor)} factor`}>
          ~{hours(eff)}
        </span>
      </div>
      <h3 className="mt-2 line-clamp-2 font-semibold leading-snug" title={t.title}>
        {t.title}
      </h3>
      <p className="mt-1 truncate text-xs text-zinc-600" title={`${a.name} · ${formatShort(a.date)} · ${a.weightage}% of grade`}>
        {a.kind === "assignment" || a.kind === "project" || a.kind === "lab" ? "due" : "on"} {relativeDay(s.today, a.date)} · {a.weightage}% · {a.name}
      </p>
      {(t.deferCount > 0 || late) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {t.deferCount >= 2 && (
            <Badge tone="red" title="Pushing the same task again and again is the strongest early sign of a late submission.">
              pushed {t.deferCount}×
            </Badge>
          )}
          {t.deferCount === 1 && <Badge tone="amber">pushed once</Badge>}
          {late && <Badge tone="red">late at current plan</Badge>}
        </div>
      )}
      <div className="mt-auto pt-3">
        {!logging ? (
          <div className="flex gap-2">
            <button type="button" onClick={() => setLogging(true)} className="btn btn-go btn-lg flex-1">
              ✓ Done
            </button>
            <button type="button" onClick={() => update((x) => deferTask(x, t.id))} className="btn text-sm">
              Not today
            </button>
          </div>
        ) : (
          <div className="space-y-2 border-2 border-black bg-white p-2 text-sm">
            <span className="font-medium">How long did it take?</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {[0.5, 0.75, 1, 1.5].map((m) => {
                const v = Math.max(0.5, Math.round(eff * m * 2) / 2);
                return (
                  <button key={m} type="button" onClick={() => setSpent(v)} className={`btn btn-sm tabular-nums ${spent === v ? "btn-gold" : ""}`}>
                    {hours(v)}
                  </button>
                );
              })}
              <input type="number" min={0.25} step={0.25} value={spent} onChange={(e) => setSpent(Number(e.target.value))} className="w-16 px-1.5 py-0.5" aria-label="Hours spent" />
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => update((x) => completeTask(x, t.id, spent > 0 ? spent : eff, new Date().getHours()))} className="btn btn-go flex-1">
                Save
              </button>
              <button type="button" onClick={() => setLogging(false)} className="btn btn-sm">
                cancel
              </button>
            </div>
          </div>
        )}
      </div>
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
  const [openDay, setOpenDay] = useState<string | null>(null);
  const days = Array.from({ length: 6 }, (_, i) => addDays(s.today, i + 1));
  return (
    <Card>
      <SectionTitle icon="clock">Coming up</SectionTitle>
      <ol className="space-y-2">
        {days.map((d) => {
          const ts = tasksOn(s, d);
          const h = ts.reduce((x, t) => x + effectiveHours(t, f), 0);
          const cap = capacityOn(s, d);
          const over = h > cap + 0.25;
          const open = openDay === d;
          return (
            <li key={d}>
              <button type="button" onClick={() => setOpenDay(open ? null : d)} aria-expanded={open} disabled={ts.length === 0} className="w-full text-left">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold">
                    {ts.length > 0 && <span className="mr-1 text-[10px]">{open ? "▲" : "▼"}</span>}
                    {formatShort(d)}
                  </span>
                  <span className={`font-pixel text-[10px] tabular-nums ${over ? "text-red-700" : ""}`}>{ts.length === 0 ? "free" : `${hours(h)}/${hours(cap)}`}</span>
                </div>
                <div className="mt-1">
                  <SegmentedBar filled={cap > 0 ? Math.min(8, Math.round((h / cap) * 8)) : 0} segments={8} color={over ? "#d7263d" : "#5da130"} label={`${formatShort(d)} load`} />
                </div>
              </button>
              {open && (
                <ul className="mt-1.5 space-y-0.5">
                  {over && <li className="text-xs text-red-700">{ts.length === 1 ? `Longer than the day's ${hours(cap)} budget: one sitting, or split it.` : "Over budget for the day."}</li>}
                  {mergeChunks(ts, (t) => effectiveHours(t, f)).map(({ key, task: t, hours: hh, part }) => {
                    const a = aById.get(t.assessmentId)!;
                    const c = cById.get(a.courseId)!;
                    return (
                      <li key={key} className="flex items-center gap-1.5 text-xs text-zinc-700">
                        <span className="h-2 w-2 shrink-0 border border-black" style={{ backgroundColor: c.color }} />
                        <span className="min-w-0 flex-1 truncate" title={t.title}>
                          <strong>{shortName(c)}</strong> {t.title}
                          {part && <span className="text-zinc-500"> ({part})</span>}
                        </span>
                        <span className="shrink-0 tabular-nums">{hours(hh)}</span>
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
