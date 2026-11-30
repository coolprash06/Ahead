// Crunch-week forecast (feature 2.3), measured in hours, not deadline counts.
//
// For each upcoming week: how many hours of work fall due that week (with the
// personal factor applied) vs how many study hours the student has that week.
// A week is a crunch when demand exceeds capacity or 3+ things are due.
// The load of a deadline's week also feeds the risk score.

import { addDays, rangeDays, startOfWeek, type ISODate } from "./dates";
import { effectiveHours, personalFactor } from "./personal";
import { capacityOn, workDeadline } from "./planner";
import type { AppState, Assessment } from "./types";

export interface WeekLoad {
  start: ISODate; // Monday
  end: ISODate; // Sunday
  /** Assessments dated in this week. */
  due: Assessment[];
  /** Remaining effective hours of work for assessments due this week. */
  demand: number;
  /** Study hours available this week (from today onward). */
  capacity: number;
  /** demand / capacity (Infinity when there is no capacity). */
  load: number;
  isCrunch: boolean;
  /** Latest day to start this week's work if it had the student's time to itself. */
  latestStart: ISODate | null;
  /** Earliest day the current plan works on this week's assessments. */
  planStart: ISODate | null;
}

const CRUNCH_DEADLINES = 3;

export function weekLoads(s: AppState, weeks = 8): WeekLoad[] {
  const f = personalFactor(s);
  const remaining = new Map<string, number>();
  for (const t of s.tasks) {
    if (t.status === "todo") remaining.set(t.assessmentId, (remaining.get(t.assessmentId) ?? 0) + effectiveHours(t, f));
  }

  const out: WeekLoad[] = [];
  const first = startOfWeek(s.today);
  for (let w = 0; w < weeks; w++) {
    const start = addDays(first, w * 7);
    const end = addDays(start, 6);
    const due = s.assessments
      .filter((a) => a.date >= start && a.date <= end && a.date >= s.today && a.dateStatus === "fixed")
      .sort((x, y) => x.date.localeCompare(y.date));
    const demand = due.reduce((x, a) => x + (remaining.get(a.id) ?? 0), 0);
    const capacity = rangeDays(start, end)
      .filter((d) => d >= s.today)
      .reduce((x, d) => x + capacityOn(s, d), 0);
    const load = capacity > 0 ? demand / capacity : demand > 0 ? Infinity : 0;

    // Walk back from the last deadline in the week, accumulating study time
    // until it covers this week's demand.
    let latestStart: ISODate | null = null;
    if (due.length > 0 && demand > 0) {
      let acc = 0;
      let d = workDeadline(due[due.length - 1]!);
      for (let i = 0; i < 90 && d >= s.today; i++, d = addDays(d, -1)) {
        acc += capacityOn(s, d);
        if (acc >= demand) {
          latestStart = d;
          break;
        }
      }
      latestStart ??= s.today;
    }

    const ids = new Set(due.map((a) => a.id));
    const planned = s.tasks
      .filter((t) => ids.has(t.assessmentId) && t.status === "todo" && t.plannedDate)
      .map((t) => t.plannedDate!)
      .sort();

    out.push({
      start,
      end,
      due,
      demand: Math.round(demand * 10) / 10,
      capacity: Math.round(capacity * 10) / 10,
      load,
      isCrunch: due.length >= CRUNCH_DEADLINES || load > 1,
      latestStart,
      planStart: planned[0] ?? null,
    });
  }
  return out;
}

/** Load of the week containing `day` (0 if outside the forecast window). */
export function loadOfWeek(weeks: WeekLoad[], day: ISODate): number {
  const w = weeks.find((x) => day >= x.start && day <= x.end);
  return w ? Math.min(w.load, 3) : 0;
}
