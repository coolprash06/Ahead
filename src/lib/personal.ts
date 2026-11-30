// Personal estimate-correction factor (suggestion 4: learns from the student now).
//
// Students systematically underestimate how long work takes (the planning
// fallacy). Every completed task records estimated vs actual hours; we learn
// a single multiplier and apply it to all future estimates.
//
// To stay stable with little data it is shrunk toward 1.0: a prior worth
// PRIOR_HOURS of perfectly-estimated work. With 0 tasks it is 1.0; after a
// few weeks it converges to the student's real ratio.

import type { AppState, Task } from "./types";
import { round1 } from "./rng";

const PRIOR_HOURS = 6;
const MIN_FACTOR = 0.6;
const MAX_FACTOR = 2.5;

export interface PersonalFactor {
  factor: number;
  /** Completed tasks it was learned from. */
  basedOn: number;
  /** Plain-English explanation for the UI. */
  reason: string;
}

export function personalFactor(state: Pick<AppState, "tasks">): PersonalFactor {
  const done = state.tasks.filter(
    (t): t is Task & { actualHours: number } => t.status === "done" && typeof t.actualHours === "number",
  );
  const est = done.reduce((s, t) => s + t.estHours, 0);
  const act = done.reduce((s, t) => s + t.actualHours, 0);
  const raw = (act + PRIOR_HOURS) / (est + PRIOR_HOURS);
  // One decimal everywhere (Today, Plan, Your Twin, the hours themselves), so
  // the factor shown is exactly the factor used.
  const factor = Math.round(Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, raw)) * 10) / 10;

  let reason: string;
  if (done.length === 0) reason = "No finished tasks yet, so estimates are used as-is.";
  else if (Math.abs(factor - 1) < 0.08)
    reason = `Your last ${done.length} tasks took about as long as estimated.`;
  else if (factor > 1)
    reason = `Your last ${done.length} tasks took ${factor.toFixed(1)}× their estimates (${round1(act)}h vs ${round1(est)}h planned), so every estimate is scaled up to match.`;
  else
    reason = `You finish faster than estimated (${round1(act)}h vs ${round1(est)}h over ${done.length} tasks), so estimates are scaled down.`;

  return { factor, basedOn: done.length, reason };
}

/** Hours a task will really take this student. */
export function effectiveHours(t: Pick<Task, "estHours">, f: PersonalFactor): number {
  return round1(t.estHours * f.factor);
}
