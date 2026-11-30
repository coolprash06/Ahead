// Early warning: late/under-prepared risk per assessment (feature 2.4).
//
// A small logistic model over four explainable signals:
//   pace      days past the deadline the student would finish, at their recent pace
//   pressure  hours of work due by the deadline / study hours available before it
//   deferrals how often the remaining tasks have been pushed back
//   crunch    how overbooked the deadline's week is (from the crunch forecast)
// Every signal becomes a plain-English reason; the biggest contributors are shown.
//
// Marks at risk (suggestion 2) = risk x weightage x severity, where severity is
// 1 for a submission (late = marks lost) and EXAM_SEVERITY for an exam
// (under-prepared ~ loses part of the marks: an explicit, stated assumption).

import { addDays, formatShort, rangeDays, type ISODate } from "./dates";
import { loadOfWeek, weekLoads, type WeekLoad } from "./crunch";
import { effectiveHours, personalFactor, type PersonalFactor } from "./personal";
import { capacityOn, replan, workDeadline } from "./planner";
import type { AppState, Assessment, Task } from "./types";
import { EXAM_KINDS } from "./types";

export const EXAM_SEVERITY = 0.35;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Logistic weights. Hand-set, then fitted on synthetic students (see eval/). */
export const RISK_WEIGHTS = {
  bias: -2.2,
  pace: 1.5, // per week of projected slip
  pressure: 2.0, // per unit of (demand / capacity) above 0
  deferrals: 0.8, // per log(1 + total pushes)
  crunch: 0.6, // per unit of deadline-week load
};
export type RiskWeights = typeof RISK_WEIGHTS;

export interface RiskContext {
  f: PersonalFactor;
  pace: number;
  adherence: number;
  weeks: WeekLoad[];
  aById: Map<string, Assessment>;
}

export interface RiskFeatures {
  remainingHours: number;
  /** All unfinished work due on or before this deadline (it must all be done first). */
  queueHours: number;
  /** Study hours available from today through the work deadline. */
  capacityHours: number;
  paceHoursPerDay: number;
  /** Long-run share of budgeted study time actually used. */
  adherence: number;
  /** Projected finish at recent pace minus the work deadline, in days (+ = late). */
  paceSlipDays: number;
  pressure: number;
  /** Exams: share of this exam's revision done by the exam date at the projected pace (0..1). */
  coverage: number;
  totalDefers: number;
  maxDefer: number;
  crunchLoad: number;
  daysLeft: number;
}

export interface Reason {
  key: keyof Omit<RiskWeights, "bias">;
  text: string;
  contribution: number;
}

export interface RecoveryStep {
  text: string;
}

export interface AssessmentRisk {
  assessment: Assessment;
  probability: number;
  band: "high" | "medium" | "low";
  marksAtRisk: number;
  features: RiskFeatures;
  reasons: Reason[];
  /** One-sentence headline, e.g. "At this pace you'll finish PPL A2 2 days late." */
  headline: string;
  recovery: RecoveryStep[];
  /** Extra hours per day that "Apply recovery plan" would add (may be empty). */
  extraHours: Record<ISODate, number>;
  /** Risk if the student follows the recovery plan. */
  probabilityAfter: number;
  /** "PPL Assignment 2" */
  label: string;
}

// ---------- pace ----------

const PACE_WINDOW = 14;
const MIN_PACE = 0.25;
/** Days the recent pace is assumed to persist before reverting to the long-run habit. */
const SHORT_TERM_DAYS = 7;

const hoursOf = (t: Task) => t.actualHours ?? t.estHours;

/** Hours/day actually worked over the last 14 days. */
export function recentPace(s: Pick<AppState, "tasks" | "today">): number {
  const from = addDays(s.today, -PACE_WINDOW);
  const recent = s.tasks
    .filter((t) => t.status === "done" && t.doneDate && t.doneDate >= from && t.doneDate < s.today)
    .reduce((x, t) => x + hoursOf(t), 0);
  return Math.max(MIN_PACE, recent / PACE_WINDOW);
}

/**
 * Long-run habit: share of planned work (by hours) the student finished by the
 * day it was first planned for, across all their history.
 */
export function adherence(s: AppState): number {
  const due = s.tasks.filter((t) => t.firstPlannedDate && t.firstPlannedDate < s.today);
  const planned = due.reduce((x, t) => x + t.estHours, 0);
  if (planned < 3) return 0.8; // too little history: assume most of the plan gets done
  const onTime = due
    .filter((t) => t.status === "done" && t.doneDate && t.doneDate <= t.firstPlannedDate!)
    .reduce((x, t) => x + t.estHours, 0);
  return clamp(onTime / planned, 0.3, 1);
}

/**
 * Days needed to get through `hours` of work: the recent pace for the next
 * week, then the student's long-run adherence x their study budget.
 */
export function daysToFinish(s: AppState, hours: number, pace: number, adh: number): number {
  let left = hours;
  for (let i = 0; i < 365; i++) {
    const rate = i < SHORT_TERM_DAYS ? pace : adh * capacityOn(s, addDays(s.today, i));
    if (rate >= left) return i + (rate > 0 ? left / rate : 1);
    left -= rate;
  }
  return 365;
}

/** Hours of work done over the next `days` days at the same pace model as daysToFinish(). */
export function hoursDoable(s: AppState, days: number, pace: number, adh: number): number {
  let h = 0;
  for (let i = 0; i < days; i++) h += i < SHORT_TERM_DAYS ? pace : adh * capacityOn(s, addDays(s.today, i));
  return h;
}

// ---------- model ----------

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Model inputs, normalised. Exported so the evaluation can fit weights on them. */
export function featureVector(x: RiskFeatures): Record<Reason["key"], number> {
  return {
    pace: clamp(x.paceSlipDays / 7, -2, 3),
    pressure: clamp(x.pressure, 0, 3),
    deferrals: Math.log1p(x.totalDefers),
    crunch: clamp(x.crunchLoad, 0, 3),
  };
}

export function scoreFeatures(x: RiskFeatures, w: RiskWeights = RISK_WEIGHTS): number {
  const v = featureVector(x);
  return sigmoid(w.bias + w.pace * v.pace + w.pressure * v.pressure + w.deferrals * v.deferrals + w.crunch * v.crunch);
}

export function computeFeatures(
  s: AppState,
  a: Assessment,
  ctx: RiskContext,
): RiskFeatures {
  const deadline = workDeadline(a);
  const todo = s.tasks.filter((t) => t.status === "todo");
  const mine = todo.filter((t) => t.assessmentId === a.id);
  const remainingHours = mine.reduce((x, t) => x + effectiveHours(t, ctx.f), 0);
  const queueHours = todo
    .filter((t) => {
      const b = ctx.aById.get(t.assessmentId);
      return b && b.dateStatus === "fixed" && b.date >= s.today && workDeadline(b) <= deadline;
    })
    .reduce((x, t) => x + effectiveHours(t, ctx.f), 0);
  const days = deadline >= s.today ? rangeDays(s.today, deadline) : [];
  const capacityHours = days.reduce((x, d) => x + capacityOn(s, d), 0);
  const need = daysToFinish(s, queueHours, ctx.pace, ctx.adherence);
  const paceSlipDays = Math.round((need - days.length) * 10) / 10;
  // Share of everything due by then that gets done at this pace; revision
  // interleaves with other work, so this exam gets the same share.
  const doable = hoursDoable(s, days.length, ctx.pace, ctx.adherence);
  const coverage = queueHours > 0 ? clamp(doable / queueHours, 0, 1) : 1;
  return {
    remainingHours,
    queueHours,
    capacityHours,
    paceHoursPerDay: ctx.pace,
    adherence: ctx.adherence,
    paceSlipDays,
    pressure: capacityHours > 0 ? queueHours / capacityHours : 3,
    coverage,
    totalDefers: mine.reduce((x, t) => x + t.deferCount, 0),
    maxDefer: mine.reduce((x, t) => Math.max(x, t.deferCount), 0),
    crunchLoad: loadOfWeek(ctx.weeks, a.date),
    daysLeft: days.length,
  };
}

// ---------- explanations ----------

const h1 = (h: number) => `${Math.round(h * 10) / 10}h`;

/** "At your recent pace (~1.1h/day) this week, then your usual 70% of planned time" */
function paceBasis(x: RiskFeatures): string {
  return `At your recent pace (~${h1(x.paceHoursPerDay)}/day) this week, then your usual ${Math.round(x.adherence * 100)}% of planned study time`;
}

function reasonsFor(a: Assessment, x: RiskFeatures, mine: Task[], w: RiskWeights): Reason[] {
  const v = featureVector(x);
  const deadline = workDeadline(a);
  const out: Reason[] = [];

  const finish = addDays(deadline, Math.round(x.paceSlipDays));
  if (EXAM_KINDS.includes(a.kind)) {
    out.push({
      key: "pace",
      contribution: w.pace * v.pace,
      text:
        x.coverage < 0.995
          ? `${paceBasis(x)}, you'd have covered ~${Math.round(x.coverage * 100)}% of the revision by ${formatShort(a.date)}.`
          : `${paceBasis(x)}, you'd cover all the revision with about ${Math.max(0, Math.round(-x.paceSlipDays))} days to spare.`,
    });
  } else if (x.paceSlipDays > 0.5) {
    out.push({
      key: "pace",
      contribution: w.pace * v.pace,
      text: `${paceBasis(x)}, you'd finish around ${formatShort(finish)}: ${Math.round(x.paceSlipDays)} day${Math.round(x.paceSlipDays) === 1 ? "" : "s"} too late.`,
    });
  } else {
    out.push({
      key: "pace",
      contribution: w.pace * v.pace,
      text: `${paceBasis(x)}, you'd finish about ${Math.max(0, Math.round(-x.paceSlipDays))} days early.`,
    });
  }

  const earlier = x.queueHours - x.remainingHours;
  out.push({
    key: "pressure",
    contribution: w.pressure * v.pressure,
    text:
      x.pressure > 1
        ? `It needs ~${h1(x.queueHours)} of work before ${formatShort(deadline)}${earlier > 0.5 ? ` (incl. ${h1(earlier)} due earlier)` : ""}, but you only have ${h1(x.capacityHours)} of study time.`
        : `~${h1(x.queueHours)} of work before ${formatShort(deadline)}${earlier > 0.5 ? ` (incl. ${h1(earlier)} due earlier)` : ""} against ${h1(x.capacityHours)} of study time (${Math.round(x.pressure * 100)}% booked).`,
  });

  if (x.totalDefers > 0) {
    const worst = [...mine].sort((p, q) => q.deferCount - p.deferCount)[0]!;
    out.push({
      key: "deferrals",
      contribution: w.deferrals * v.deferrals,
      text: `"${worst.title}" has been pushed back ${worst.deferCount}×${x.totalDefers > worst.deferCount ? ` (${x.totalDefers} pushes across its tasks)` : ""}.`,
    });
  }

  if (x.crunchLoad > 0.9) {
    out.push({
      key: "crunch",
      contribution: w.crunch * v.crunch,
      text: `It falls in a crunch week (${Math.round(x.crunchLoad * 100)}% of that week's study time is already needed).`,
    });
  }

  return out.sort((p, q) => q.contribution - p.contribution);
}

// ---------- recovery ----------

const MAX_EXTRA_PER_DAY = 2;

function recoveryFor(
  s: AppState,
  a: Assessment,
  x: RiskFeatures,
  mine: Task[],
): { steps: RecoveryStep[]; extra: Record<ISODate, number>; targetPace: number } {
  const deadline = workDeadline(a);
  const steps: RecoveryStep[] = [];
  const targetPace = x.daysLeft > 0 ? x.queueHours / x.daysLeft : x.queueHours;

  const next = [...mine].sort((p, q) => (p.plannedDate ?? "9").localeCompare(q.plannedDate ?? "9") || p.seq - q.seq)[0];
  if (next) {
    steps.push({
      text: `Start with "${next.title}"${next.deferCount >= 2 ? `: it's been pushed ${next.deferCount}× and everything after it waits on it` : ""}.`,
    });
  }
  if (targetPace > x.paceHoursPerDay + 0.1) {
    steps.push({
      text: `Work ~${h1(targetPace)}/day until ${formatShort(deadline)} (you've averaged ${h1(x.paceHoursPerDay)}/day lately), so it's +${h1(targetPace - x.paceHoursPerDay)} a day.`,
    });
  }

  // Not enough study time at all: add hours, weekends first.
  const extra: Record<ISODate, number> = {};
  let deficit = x.queueHours - x.capacityHours;
  if (deficit > 0.25) {
    const days = rangeDays(s.today, deadline);
    const order = [...days].sort((p, q) => weekendFirst(p) - weekendFirst(q) || p.localeCompare(q));
    for (const d of order) {
      if (deficit <= 0) break;
      const add = Math.min(MAX_EXTRA_PER_DAY, Math.ceil(deficit * 2) / 2);
      extra[d] = add;
      deficit -= add;
    }
    const list = Object.entries(extra)
      .sort(([p], [q]) => p.localeCompare(q))
      .map(([d, hh]) => `+${h1(hh)} ${formatShort(d)}`)
      .join(", ");
    steps.push({ text: `Your study time before the deadline is ~${h1(x.queueHours - x.capacityHours)} short. Add ${list}.` });
  }

  if (EXAM_KINDS.includes(a.kind)) {
    steps.push({ text: "Revise the highest-weight topics first (the plan already orders them)." });
  }
  return { steps, extra, targetPace };
}

function weekendFirst(d: ISODate): number {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6 ? 0 : 1;
}

// ---------- public API ----------

export function assessRisks(s: AppState, w: RiskWeights = RISK_WEIGHTS): AssessmentRisk[] {
  const f = personalFactor(s);
  const pace = recentPace(s);
  const weeks = weekLoads(s, 10);
  const aById = new Map(s.assessments.map((a) => [a.id, a]));
  const ctx: RiskContext = { f, pace, adherence: adherence(s), weeks, aById };

  const live = s.assessments.filter(
    (a) => a.dateStatus === "fixed" && a.date >= s.today && s.tasks.some((t) => t.assessmentId === a.id && t.status === "todo"),
  );

  return live
    .map((a) => {
      const mine = s.tasks.filter((t) => t.assessmentId === a.id && t.status === "todo");
      const features = computeFeatures(s, a, ctx);
      const probability = scoreFeatures(features, w);
      const severity = EXAM_KINDS.includes(a.kind) ? EXAM_SEVERITY : 1;
      const reasons = reasonsFor(a, features, mine, w);
      const { steps, extra, targetPace } = recoveryFor(s, a, features, mine);

      // Risk if the plan is followed: pace rises to the target, extra hours added.
      const s2 = Object.keys(extra).length ? withExtra(s, extra) : s;
      const after = computeFeatures(s2, a, { ...ctx, pace: Math.max(pace, targetPace), adherence: 1 });
      const probabilityAfter = scoreFeatures({ ...after, totalDefers: 0 }, w);

      const slip = Math.round(features.paceSlipDays);
      const c = s.courses.find((x) => x.id === a.courseId);
      const short = `${c?.short ?? c?.code ?? ""} ${a.name.split(":")[0]}`.trim();
      const exam = EXAM_KINDS.includes(a.kind);
      const headline =
        exam && features.coverage < 0.995
          ? `At this pace you'll have covered ~${Math.round(features.coverage * 100)}% of revision by the ${short.replace(/^\S+ /, "")}.`
          : slip >= 1 && !exam
          ? `At this pace you'll finish ${short} ${slip} day${slip === 1 ? "" : "s"} late.`
          : features.pressure > 1
            ? `${short} doesn't fit in the study time you have before it.`
            : probability >= 0.3
              ? `${short} is at risk.`
              : `${short} is on track.`;

      return {
        assessment: a,
        probability,
        band: probability >= 0.6 ? "high" : probability >= 0.3 ? "medium" : "low",
        marksAtRisk: Math.round(probability * a.weightage * severity * 10) / 10,
        features,
        reasons,
        headline,
        recovery: steps,
        extraHours: extra,
        probabilityAfter,
        label: short,
      } satisfies AssessmentRisk;
    })
    .sort((x, y) => y.marksAtRisk - x.marksAtRisk);
}

function withExtra(s: AppState, extra: Record<ISODate, number>): AppState {
  const merged = { ...(s.settings.extra ?? {}) };
  for (const [d, hh] of Object.entries(extra)) merged[d] = (merged[d] ?? 0) + hh;
  return { ...s, settings: { ...s.settings, extra: merged } };
}

/** Action: commit the recovery plan's extra hours and replan. */
export function applyRecovery(s: AppState, extra: Record<ISODate, number>): AppState {
  return replan(withExtra(s, extra));
}

// ---------- combined recovery (all at-risk items together) ----------

export interface CombinedRecovery {
  /** Daily hours needed from today to get every at-risk item done in time. */
  perDay: number;
  /** Latest deadline among them. */
  until: ISODate;
  /** Hours/day the plan has on average over that window, and the recent pace. */
  capacityPerDay: number;
  pace: number;
  realistic: boolean;
  /** If not realistic: what to defer (fewest marks per hour first) and the daily hours without it. */
  defer: { label: string; hours: number; marks: number }[];
  perDayAfterDefer: number;
  count: number;
}

/**
 * Recovery plans are computed per card; this is the one line for all of them:
 * the binding constraint is the deadline whose queue (everything due by it)
 * needs the most hours per remaining day.
 */
export function combinedRecovery(s: AppState, risks: AssessmentRisk[]): CombinedRecovery | null {
  const at = risks.filter((r) => r.band !== "low" && r.features.daysLeft > 0);
  if (at.length < 2) return null;
  const perDay = (items: AssessmentRisk[], dropped: AssessmentRisk[]) =>
    Math.max(
      ...items.map((r) => {
        const dl = workDeadline(r.assessment);
        const minus = dropped.filter((d) => workDeadline(d.assessment) <= dl).reduce((x, d) => x + d.features.remainingHours, 0);
        return (r.features.queueHours - minus) / r.features.daysLeft;
      }),
    );
  const until = at.map((r) => workDeadline(r.assessment)).sort().at(-1)!;
  const days = rangeDays(s.today, until);
  const capacityPerDay = days.reduce((x, d) => x + capacityOn(s, d), 0) / Math.max(1, days.length);
  const limit = capacityPerDay + MAX_EXTRA_PER_DAY;
  const need = perDay(at, []);
  const pace = at[0]!.features.paceHoursPerDay;
  const realistic = need <= limit;
  const defer: AssessmentRisk[] = [];
  let after = need;
  if (!realistic) {
    // Fewest marks at risk per hour of remaining work go first.
    const order = [...at].sort((p, q) => p.marksAtRisk / Math.max(0.5, p.features.remainingHours) - q.marksAtRisk / Math.max(0.5, q.features.remainingHours));
    for (const r of order) {
      if (after <= limit || defer.length >= at.length - 1) break;
      defer.push(r);
      const rest = at.filter((x) => !defer.includes(x));
      after = perDay(rest, defer);
    }
  }
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    perDay: r1(need),
    until,
    capacityPerDay: r1(capacityPerDay),
    pace: r1(pace),
    realistic,
    defer: defer.map((r) => ({ label: r.label, hours: r1(r.features.remainingHours), marks: r.marksAtRisk })),
    perDayAfterDefer: r1(after),
    count: at.length,
  };
}
