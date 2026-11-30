"use client";

import { useState } from "react";
import { addDays, formatDayMonth, formatShort, relativeDay } from "@/lib/dates";
import { weekLoads } from "@/lib/crunch";
import { applyRecovery, assessRisks, combinedRecovery, type AssessmentRisk } from "@/lib/risk";
import { update } from "@/lib/store";
import type { AppState, Course } from "@/lib/types";
import { CourseChip, hours, shortName } from "./ui";

/** Assessments due within this many days get full cards on Today. */
const NEAR_DAYS = 21;

const BAND = {
  high: { pill: "bg-red-600 text-white", ring: "border-red-200", label: "High risk" },
  medium: { pill: "bg-amber-500 text-white", ring: "border-amber-200", label: "Medium risk" },
  low: { pill: "bg-emerald-600 text-white", ring: "border-zinc-200", label: "On track" },
} as const;

export function RiskPanel({ s }: { s: AppState }) {
  const risks = assessRisks(s);
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  const horizon = addDays(s.today, NEAR_DAYS);
  const near = risks.filter((r) => r.assessment.date <= horizon);
  const farAll = risks.filter((r) => r.assessment.date > horizon && r.band !== "low");
  // High-risk items always get a card, however far out; medium ones stay in the summary line.
  const farHigh = farAll.filter((r) => r.band === "high");
  const far = farAll.filter((r) => r.band !== "high");
  const shown = near.filter((r) => r.band !== "low").slice(0, 3);
  const combined = combinedRecovery(s, [...shown, ...farHigh]);

  // Share of each course's grade at risk (next 3 weeks). Percentages of
  // different courses' grades are never added together.
  const perCourse = s.courses
    .map((c) => ({ c, marks: near.filter((r) => r.assessment.courseId === c.id).reduce((x, r) => x + r.marksAtRisk, 0) }))
    .filter((x) => x.marks > 0.05);
  const worst = Math.max(0, ...perCourse.map((x) => x.marks));

  const crunch = weekLoads(s, 4).find((w) => w.isCrunch && w.due.length > 0);
  // On track when the plan already starts this week's work on or before the safe start date.
  const crunchOk = !!crunch?.latestStart && !!crunch.planStart && crunch.planStart <= crunch.latestStart;

  return (
    <section className="rounded-xl border border-zinc-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-100 p-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Early warning · next 3 weeks</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight">
            {worst >= 0.5 ? <>Up to {worst.toFixed(1)}% of a course grade at risk</> : "Nothing at risk right now"}
          </p>
          {worst >= 0.5 && (
            <p className="mt-1 text-sm text-zinc-600">
              {perCourse.map(({ c, marks }, i) => (
                <span key={c.id}>
                  {i > 0 && <span className="text-zinc-300"> · </span>}
                  <span className="font-medium" style={{ color: c.color }}>
                    {shortName(c)}
                  </span>{" "}
                  <span className="tabular-nums">{marks.toFixed(1)}%</span>
                </span>
              ))}{" "}
              of grade at risk
            </p>
          )}
        </div>
      </div>

      {crunch && (
        <div className={`flex gap-3 border-b border-zinc-100 px-5 py-3 text-sm ${crunchOk ? "bg-emerald-50/70" : "bg-red-50/70"}`}>
          <span className={`mt-0.5 ${crunchOk ? "text-emerald-600" : "text-red-600"}`} aria-hidden>
            {crunchOk ? "✓" : "▲"}
          </span>
          <p className="text-zinc-700">
            <strong>Crunch week of {formatDayMonth(crunch.start)}:</strong> {crunch.due.length} deadline{crunch.due.length > 1 ? "s" : ""} (
            {crunch.due.map((a) => `${shortName(cById.get(a.courseId)!)} ${a.name.split(":")[0]}`).join(", ")}), ~{hours(crunch.demand)} of work vs{" "}
            {hours(crunch.capacity)} of study time that week.{" "}
            {crunch.latestStart &&
              (crunchOk ? (
                <>
                  <strong className="text-emerald-700">On track:</strong> your plan starts {formatShort(crunch.planStart!)}, before the safe start
                  date of {formatShort(crunch.latestStart)}.
                </>
              ) : (
                <>
                  <strong className="text-red-700">Start by {formatShort(crunch.latestStart)}:</strong>{" "}
                  {crunch.planStart
                    ? `your plan doesn't start this work until ${formatShort(crunch.planStart)}, which is too late.`
                    : "none of this work is scheduled yet."}
                </>
              ))}
          </p>
        </div>
      )}

      {combined && (
        <div className={`border-b border-zinc-100 px-5 py-3 text-sm ${combined.realistic ? "bg-zinc-50" : "bg-amber-50/70"}`}>
          <p className="text-zinc-700">
            <strong>To fix all {combined.count} together:</strong> ~{hours(combined.perDay)}/day until {formatShort(combined.until)} (your plan has ~
            {hours(combined.capacityPerDay)}/day; you&apos;ve averaged {hours(combined.pace)}/day lately).
            {combined.realistic ? (
              <> That fits if you stick to the plan{combined.perDay > combined.capacityPerDay ? " and add the hours below" : ""}.</>
            ) : (
              <>
                {" "}
                That&apos;s more than you can realistically add. Defer{" "}
                {combined.defer.map((d, i) => (
                  <span key={d.label}>
                    {i > 0 && " and "}
                    <strong>{d.label}</strong> ({hours(d.hours)}, {d.marks.toFixed(1)}% of grade at risk)
                  </span>
                ))}{" "}
                first: it buys the fewest marks per hour. Then ~{hours(combined.perDayAfterDefer)}/day covers the rest.
              </>
            )}
          </p>
        </div>
      )}

      <div className="divide-y divide-zinc-100">
        {shown.length === 0 && <p className="p-5 text-sm text-zinc-500">Everything due in the next 3 weeks is on track at your current pace.</p>}
        {shown.map((r) => (
          <RiskCard key={r.assessment.id} r={r} course={cById.get(r.assessment.courseId)!} s={s} />
        ))}
      </div>

      {farHigh.length > 0 && (
        <div className="border-t border-zinc-100">
          <p className="px-5 pt-4 text-xs font-medium uppercase tracking-wide text-red-700">High risk, further out</p>
          <div className="divide-y divide-zinc-100">
            {farHigh.map((r) => (
              <RiskCard key={r.assessment.id} r={r} course={cById.get(r.assessment.courseId)!} s={s} defaultOpen={false} />
            ))}
          </div>
        </div>
      )}

      {far.length > 0 && (
        <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
          Further out:{" "}
          {far
            .slice(0, 3)
            .map((r) => `${r.label} ${Math.round(r.probability * 100)}% risk (${r.marksAtRisk.toFixed(1)}% of ${shortName(cById.get(r.assessment.courseId)!)} grade)`)
            .join(" · ")}
        </p>
      )}
    </section>
  );
}

function RiskCard({ r, course, s, defaultOpen }: { r: AssessmentRisk; course: Course; s: AppState; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? r.band === "high");
  const b = BAND[r.band];
  const a = r.assessment;
  const canApply = Object.keys(r.extraHours).length > 0;
  const isExam = !(a.kind === "assignment" || a.kind === "project" || a.kind === "lab");

  return (
    <article className="p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className={`rounded-lg px-2.5 py-1 text-center ${b.pill}`}>
          <div className="text-lg font-semibold leading-tight tabular-nums">{Math.round(r.probability * 100)}%</div>
          <div className="text-[10px] uppercase tracking-wide opacity-90">{isExam ? "under-prep." : "late"}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <CourseChip course={course} />
            <h3 className="font-medium">{a.name}</h3>
          </div>
          <p className="mt-0.5 text-sm text-zinc-700">{r.headline}</p>
          <p className="mt-0.5 text-xs text-zinc-500">
            {isExam ? "On" : "Due"} {formatShort(a.date)} ({relativeDay(s.today, a.date)}) · worth {a.weightage}% ·{" "}
            <strong className="text-zinc-700">≈{r.marksAtRisk.toFixed(1)}% of your {shortName(course)} grade at risk</strong>
          </p>
        </div>
        <button onClick={() => setOpen(!open)} className="text-xs text-zinc-500 underline hover:text-zinc-800">
          {open ? "hide" : "why + recovery plan"}
        </button>
      </div>

      {open && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <h4 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-zinc-500">Why</h4>
            <ul className="space-y-1.5 text-sm text-zinc-700">
              {r.reasons
                .filter((x) => x.contribution > 0.2)
                .slice(0, 3)
                .map((x) => (
                  <li key={x.key} className="flex gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
                    {x.text}
                  </li>
                ))}
            </ul>
          </div>
          <div className="rounded-lg bg-zinc-50 p-3">
            <h4 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-zinc-500">Recovery plan</h4>
            <ol className="list-decimal space-y-1 pl-4 text-sm text-zinc-700">
              {r.recovery.map((x, i) => (
                <li key={i}>{x.text}</li>
              ))}
            </ol>
            <p className="mt-2 text-xs text-zinc-600">
              Following it brings the risk from <strong>{Math.round(r.probability * 100)}%</strong> to{" "}
              <strong className="text-emerald-700">{Math.round(r.probabilityAfter * 100)}%</strong>.
            </p>
            {canApply && (
              <button
                onClick={() => update((x) => applyRecovery(x, r.extraHours))}
                className="mt-2 rounded-md bg-zinc-900 px-3 py-1.5 text-xs text-white hover:bg-zinc-700"
              >
                Add these hours to my plan
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
