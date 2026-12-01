"use client";

import { useState } from "react";
import { addDays, formatDayMonth, formatShort, relativeDay } from "@/lib/dates";
import { weekLoads } from "@/lib/crunch";
import { applyRecovery, assessRisks, combinedRecovery, type AssessmentRisk } from "@/lib/risk";
import { update } from "@/lib/store";
import type { AppState, Course } from "@/lib/types";
import { CourseChip, hours, PixelIcon, SectionTitle, shortAssessment, shortName } from "./ui";

/** Assessments due within this many days get full tiles on Today. */
const NEAR_DAYS = 21;

const BAND = {
  high: { tile: "bg-redstone text-white", label: "High risk" },
  medium: { tile: "bg-gold text-ink", label: "Medium risk" },
  low: { tile: "bg-grass text-ink", label: "On track" },
} as const;

export function RiskPanel({ s }: { s: AppState }) {
  const [details, setDetails] = useState(false);
  const risks = assessRisks(s);
  const cById = new Map(s.courses.map((c) => [c.id, c]));
  const horizon = addDays(s.today, NEAR_DAYS);
  const near = risks.filter((r) => r.assessment.date <= horizon);
  const farAll = risks.filter((r) => r.assessment.date > horizon && r.band !== "low");
  // High-risk items always get a tile, however far out; medium ones stay in the summary line.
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
    <section className="panel p-4">
      <SectionTitle icon="flame" right="next 3 weeks">
        Early warning
      </SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        {worst >= 0.5 ? (
          <>
            <span className="font-pixel text-sm text-red-700">{worst.toFixed(1)}%</span>
            <span className="text-sm font-medium">of a course grade at risk</span>
            {perCourse.map(({ c, marks }) => (
              <span key={c.id} className="inline-flex items-center gap-1 border-2 border-black bg-white px-1.5 py-0.5 text-xs font-bold tabular-nums">
                <span className="h-2.5 w-2.5 border border-black" style={{ backgroundColor: c.color }} />
                {shortName(c)} {marks.toFixed(1)}%
              </span>
            ))}
          </>
        ) : (
          <span className="flex items-center gap-2 text-sm font-medium">
            <PixelIcon name="check" size={16} /> Nothing at risk right now
          </span>
        )}
      </div>

      {(crunch || combined) && (
        <div className={`mt-3 border-2 border-black px-3 py-2 text-sm ${crunch && !crunchOk ? "bg-red-50" : combined && !combined.realistic ? "bg-amber-50" : "bg-emerald-50"}`}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {crunch && (
              <span className="flex items-center gap-1.5">
                <PixelIcon name="hourglass" size={16} />
                <strong>Crunch {formatDayMonth(crunch.start)}:</strong> {crunch.due.length} due, ~{hours(crunch.demand)} vs {hours(crunch.capacity)}
                {crunch.latestStart && (
                  <strong className={crunchOk ? "text-emerald-800" : "text-red-700"}>· {crunchOk ? "on track" : `start by ${formatShort(crunch.latestStart)}`}</strong>
                )}
              </span>
            )}
            {combined && (
              <span className="flex items-center gap-1.5">
                <PixelIcon name="shield" size={16} />
                <strong>Fix all {combined.count}:</strong> ~{hours(combined.perDay)}/day to {formatShort(combined.until)}
                {!combined.realistic && <strong className="text-amber-800">· too much, defer one</strong>}
              </span>
            )}
            <button type="button" onClick={() => setDetails(!details)} aria-expanded={details} className="btn btn-sm ml-auto">
              {details ? "▲ less" : "▼ details"}
            </button>
          </div>
          {details && (
            <div className="mt-2 space-y-1.5 border-t-2 border-black/20 pt-2 text-zinc-700">
              {crunch && (
                <p>
                  Week of {formatDayMonth(crunch.start)}: {crunch.due.map((a) => `${shortName(cById.get(a.courseId)!)} ${a.name.split(":")[0]}`).join(", ")}.{" "}
                  {crunch.latestStart &&
                    (crunchOk
                      ? `Your plan starts ${formatShort(crunch.planStart!)}, before the safe start date of ${formatShort(crunch.latestStart)}.`
                      : crunch.planStart
                        ? `Your plan doesn't start this work until ${formatShort(crunch.planStart)}, which is too late.`
                        : "None of this work is scheduled yet.")}
                </p>
              )}
              {combined && (
                <p>
                  Your plan has ~{hours(combined.capacityPerDay)}/day; you&apos;ve averaged {hours(combined.pace)}/day lately.{" "}
                  {combined.realistic ? (
                    <>That fits if you stick to the plan{combined.perDay > combined.capacityPerDay ? " and add the hours in the tiles below" : ""}.</>
                  ) : (
                    <>
                      Defer{" "}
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
              )}
            </div>
          )}
        </div>
      )}

      {shown.length === 0 && farHigh.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">Everything due in the next 3 weeks is on track at your current pace.</p>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {shown.map((r) => (
            <RiskTile key={r.assessment.id} r={r} course={cById.get(r.assessment.courseId)!} s={s} />
          ))}
          {farHigh.map((r) => (
            <RiskTile key={r.assessment.id} r={r} course={cById.get(r.assessment.courseId)!} s={s} further />
          ))}
        </div>
      )}

      {far.length > 0 && (
        <p className="mt-3 truncate text-xs text-zinc-500" title={far.map((r) => `${r.label} ${Math.round(r.probability * 100)}%`).join(" · ")}>
          Further out:{" "}
          {far
            .slice(0, 3)
            .map((r) => `${r.label} ${Math.round(r.probability * 100)}%`)
            .join(" · ")}
        </p>
      )}
    </section>
  );
}

function RiskTile({ r, course, s, further }: { r: AssessmentRisk; course: Course; s: AppState; further?: boolean }) {
  const [open, setOpen] = useState(false);
  const b = BAND[r.band];
  const a = r.assessment;
  const canApply = Object.keys(r.extraHours).length > 0;
  const isExam = !(a.kind === "assignment" || a.kind === "project" || a.kind === "lab");

  return (
    <article className={`border-[3px] border-black bg-white shadow-[3px_3px_0_#000] ${open ? "sm:col-span-2" : ""}`}>
      <div className="flex items-stretch">
        <div className={`flex w-20 shrink-0 flex-col items-center justify-center border-r-[3px] border-black px-1 py-2 ${b.tile}`} title={b.label}>
          <span className="font-pixel text-base tabular-nums">{Math.round(r.probability * 100)}%</span>
          <span className="mt-1 text-[11px] font-bold uppercase">{isExam ? "under-prep" : "late"}</span>
        </div>
        <div className="min-w-0 flex-1 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <CourseChip course={course} />
            {further && <span className="text-[11px] font-bold uppercase text-red-700">further out</span>}
          </div>
          <h3 className="mt-1 line-clamp-2 font-semibold leading-snug" title={a.name}>
            {shortAssessment(a.name)}
          </h3>
          <p className="truncate text-xs text-zinc-600" title={r.headline}>
            {isExam ? "On" : "Due"} {relativeDay(s.today, a.date)} · ≈{r.marksAtRisk.toFixed(1)}% of {shortName(course)} grade
          </p>
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="btn btn-sm mt-2">
            {open ? "▲ hide" : "▼ why + recovery"}
          </button>
        </div>
      </div>

      {open && (
        <div className="grid gap-3 border-t-[3px] border-black p-3 sm:grid-cols-2">
          <div>
            <p className="text-sm font-medium">{r.headline}</p>
            <p className="mt-0.5 text-xs text-zinc-500">
              {formatShort(a.date)} · worth {a.weightage}%
            </p>
            <h4 className="mb-1 mt-2 font-pixel text-[10px]">Why</h4>
            <ul className="space-y-1 text-sm text-zinc-700">
              {r.reasons
                .filter((x) => x.contribution > 0.2)
                .slice(0, 3)
                .map((x) => (
                  <li key={x.key} className="flex gap-2">
                    <span className="mt-1.5 h-2 w-2 shrink-0 bg-black" />
                    {x.text}
                  </li>
                ))}
            </ul>
          </div>
          <div className="border-2 border-black bg-paper p-3">
            <h4 className="mb-1 font-pixel text-[10px]">Recovery plan</h4>
            <ol className="list-decimal space-y-1 pl-4 text-sm text-zinc-700">
              {r.recovery.map((x, i) => (
                <li key={i}>{x.text}</li>
              ))}
            </ol>
            <p className="mt-2 flex items-center gap-2 text-sm">
              <span className="font-pixel text-xs text-red-700">{Math.round(r.probability * 100)}%</span>→
              <span className="font-pixel text-xs text-emerald-700">{Math.round(r.probabilityAfter * 100)}%</span>
              <span className="text-xs text-zinc-500">if you follow it</span>
            </p>
            {canApply && (
              <button type="button" onClick={() => update((x) => applyRecovery(x, r.extraHours))} className="btn btn-go mt-2 text-sm">
                Add these hours to my plan
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
