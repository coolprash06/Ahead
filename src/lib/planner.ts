// Adaptive planner (feature 2.2).
//
// replan() is pure and idempotent; it runs after every change:
//  1. Roll over: any unfinished task planned for a past day counts as missed
//     (deferCount + 1) and goes back in the pool. A missed day therefore
//     reshuffles everything automatically.
//  2. Scale every estimate by the student's learned personal factor.
//  3. Place tasks earliest-deadline-first (ties: more marks at stake first),
//     each on the first day with enough free hours, never before the previous
//     step of the same assessment, never on an unavailable day.
//
// A task that can't fit before its deadline is still placed (after it) so the
// plan stays honest: the risk engine reports it as projected late.

import { addDays, dayOfWeek, type ISODate } from "./dates";
import { effectiveHours, personalFactor } from "./personal";
import { planDeadline, retune } from "./tune";
import type { AppState, Assessment, Task } from "./types";
import { EXAM_KINDS } from "./types";

/** How far ahead the planner looks. */
const HORIZON_DAYS = 120;
/** A day may go this many hours over budget before we spill to the next day. */
const OVERFLOW_TOLERANCE = 0.25;

/** Last day work on an assessment can happen: exams the day before, submissions on the day. */
export function workDeadline(a: Assessment): ISODate {
  return EXAM_KINDS.includes(a.kind) ? addDays(a.date, -1) : a.date;
}

export function capacityOn(s: Pick<AppState, "settings">, day: ISODate): number {
  if (s.settings.unavailable.includes(day)) return 0;
  return (s.settings.capacity[dayOfWeek(day)] ?? 0) + (s.settings.extra?.[day] ?? 0);
}

export function replan(s0: AppState): AppState {
  // Revision not started yet is rebuilt from the twin (topic weights, target grade, session length).
  const s = retune(s0);
  const today = s.today;
  const f = personalFactor(s);
  const aById = new Map(s.assessments.map((a) => [a.id, a]));

  // 1. Roll over missed work; drop stale "not before" marks.
  const tasks: Task[] = s.tasks.map((t) => {
    if (t.status !== "todo") return t;
    const missed = t.plannedDate !== null && t.plannedDate < today;
    return {
      ...t,
      deferCount: missed ? t.deferCount + 1 : t.deferCount,
      plannedDate: null,
      notBefore: t.notBefore && t.notBefore > today ? t.notBefore : undefined,
    };
  });

  // Hours already spent today count against today's budget.
  const used = new Map<ISODate, number>();
  for (const t of tasks) {
    if (t.status === "done" && t.doneDate === today) {
      used.set(today, (used.get(today) ?? 0) + (t.actualHours ?? effectiveHours(t, f)));
    }
  }

  // 2/3. Priority order: deadline, then marks at stake, then step order.
  const pool = tasks
    .filter((t) => {
      const a = aById.get(t.assessmentId);
      // TBA dates aren't guessed; assessments already over can't be worked on.
      return t.status === "todo" && a && a.dateStatus === "fixed" && a.date >= today;
    })
    .sort((x, y) => {
      const ax = aById.get(x.assessmentId)!;
      const ay = aById.get(y.assessmentId)!;
      // Submissions are ordered by the twin's internal deadline (pulled earlier for late starters).
      return (
        planDeadline(ax, s.twin).localeCompare(planDeadline(ay, s.twin)) ||
        ay.weightage - ax.weightage ||
        ax.id.localeCompare(ay.id) ||
        x.seq - y.seq
      );
    });

  const lastStepDay = new Map<string, ISODate>();
  const placed = new Map<string, ISODate>();

  for (const t of pool) {
    const h = effectiveHours(t, f);
    let d = today;
    if (t.notBefore && t.notBefore > d) d = t.notBefore;
    const prev = lastStepDay.get(t.assessmentId);
    if (prev && prev > d) d = prev;

    for (let i = 0; i < HORIZON_DAYS; i++, d = addDays(d, 1)) {
      const cap = capacityOn(s, d);
      if (cap <= 0) continue;
      const u = used.get(d) ?? 0;
      // Fits in what's left today; or the day is empty and the task is simply
      // longer than a whole day's budget (rare: chunks are sized to fit the
      // smallest day; the UI explains it when it happens).
      if (u + h <= cap + OVERFLOW_TOLERANCE || u === 0) {
        used.set(d, u + h);
        placed.set(t.id, d);
        lastStepDay.set(t.assessmentId, d);
        break;
      }
    }
  }

  return {
    ...s,
    tasks: tasks.map((t) => {
      const d = placed.get(t.id);
      if (!d) return t;
      return { ...t, plannedDate: d, firstPlannedDate: t.firstPlannedDate ?? d };
    }),
  };
}

// ---- Actions (each returns a new, replanned state) ----

export function completeTask(s: AppState, taskId: string, actualHours: number, doneHour?: number): AppState {
  return replan({
    ...s,
    tasks: s.tasks.map((t) =>
      t.id === taskId ? { ...t, status: "done", doneDate: s.today, actualHours, doneHour, notBefore: undefined } : t,
    ),
  });
}

/** "Not today": push to tomorrow or later. Counts as a deferral (a risk signal). */
export function deferTask(s: AppState, taskId: string): AppState {
  return replan({
    ...s,
    tasks: s.tasks.map((t) =>
      t.id === taskId ? { ...t, deferCount: t.deferCount + 1, notBefore: addDays(s.today, 1), plannedDate: null } : t,
    ),
  });
}

/** Undo a completion made today (fat-finger protection). */
export function reopenTask(s: AppState, taskId: string): AppState {
  return replan({
    ...s,
    tasks: s.tasks.map((t) =>
      t.id === taskId ? { ...t, status: "todo", doneDate: undefined, actualHours: undefined, doneHour: undefined } : t,
    ),
  });
}

/** Demo control: move the clock forward a day. Anything not done today becomes missed. */
export function advanceDay(s: AppState): AppState {
  return replan({ ...s, today: addDays(s.today, 1) });
}

/** Bring the app's clock up to the real date (missed days roll over). */
export function syncToday(s: AppState, realToday: ISODate): AppState {
  return s.today < realToday ? replan({ ...s, today: realToday }) : s;
}

// ---- Selectors ----

export function tasksOn(s: AppState, day: ISODate): Task[] {
  return s.tasks.filter((t) => t.plannedDate === day && t.status === "todo");
}

export function doneOn(s: AppState, day: ISODate): Task[] {
  return s.tasks.filter((t) => t.status === "done" && t.doneDate === day);
}

export function isProjectedLate(t: Task, a: Assessment): boolean {
  return t.status === "todo" && t.plannedDate !== null && t.plannedDate > workDeadline(a);
}
