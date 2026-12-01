// The twin feeds the roadmap (step 3). Deterministic, and every adjustment
// comes with a plain-English reason (twinAdjustments, shown on the Plan page):
//  - internal deadline: submissions are ordered as if due internalBufferDays()
//    earlier, for students who usually work on the eve;
//  - topic weights: revision time per topic scales with the student's level
//    (beginner / weak 1.5x, advanced / strong 0.7x);
//  - target grade: aiming for an A adds revision hours;
//  - chunk size: revision chunks match the student's typical session;
//  - exam predictor: topics likely to come get up to 1.4x the time (unlikely ones down to 0.6x) and are
//    revised first (predict/index.ts predictionFactor).
// Only revision nobody has started (no task done, missed or pushed) is rebuilt,
// so the student's history is never rewritten.

import { breakdown, MAX_CHUNK_HOURS } from "./breakdown";
import { addDays, formatShort, type ISODate } from "./dates";
import { personalFactor } from "./personal";
import { coursePrediction, predictionFactor } from "./predict";
import { internalBufferDays, topicLevel, twinCourse, type Grade, type Level, type Twin } from "./twin";
import type { AppState, Assessment, Course, Task } from "./types";
import { EXAM_KINDS } from "./types";

const BUILD = new Set(["assignment", "project", "lab"]);
export const LEVEL_WEIGHT: Record<Level, number> = { beginner: 1.5, intermediate: 1, advanced: 0.7 };
const TARGET_HOURS: Partial<Record<Grade, number>> = { A: 1.2, "A-": 1.1 };

/** Day the planner aims to finish an assessment: submissions earlier by the twin's buffer. */
export function planDeadline(a: Assessment, twin: Twin | undefined): ISODate {
  if (!BUILD.has(a.kind)) return addDays(a.date, -1);
  return addDays(a.date, -internalBufferDays(twin));
}

export function topicWeightFn(twin: Twin | undefined, course: Course, s?: Pick<AppState, "pastPapers">): ((topicId: string) => number) | undefined {
  if (!twin) return undefined;
  return (id) => {
    const t = course.topics.find((x) => x.id === id);
    if (!t) return 1;
    const pred = s ? predictionFactor(s, course.id, t.name).factor : 1;
    return t.lectures * LEVEL_WEIGHT[topicLevel(twin, course.id, t.name).level] * pred;
  };
}

export function targetFactor(twin: Twin | undefined, courseId: string): number {
  const g = twin ? twinCourse(twin, courseId)?.targetGrade : null;
  return (g && TARGET_HOURS[g]) || 1;
}

/** Max estimated hours per revision chunk so one chunk ≈ one typical session (after the personal factor). */
export function chunkHours(twin: Twin | undefined, factor: number): number {
  if (!twin) return MAX_CHUNK_HOURS;
  const h = twin.behaviour.sessionLengthMin / 60 / Math.max(0.5, factor);
  return Math.min(MAX_CHUNK_HOURS, Math.max(0.5, Math.round(h * 2) / 2));
}

/** Rebuild not-yet-started revision for upcoming exams from the twin. */
export function retune(s: AppState): AppState {
  if (!s.twin) return s;
  const f = personalFactor(s).factor;
  const maxChunk = chunkHours(s.twin, f);
  let tasks = s.tasks;
  let changed = false;
  for (const a of s.assessments) {
    if (!EXAM_KINDS.includes(a.kind) || a.dateStatus !== "fixed" || a.date < s.today) continue;
    const mine = tasks.filter((t) => t.assessmentId === a.id);
    const untouched = mine.every((t) => t.status === "todo" && t.deferCount === 0 && !(t.plannedDate && t.plannedDate < s.today));
    if (!mine.length || !untouched) continue;
    const course = s.courses.find((c) => c.id === a.courseId);
    if (!course) continue;
    const scaled = { ...a, estHours: Math.round(a.estHours * targetFactor(s.twin, a.courseId) * 10) / 10 };
    const prev = new Map(mine.map((t) => [t.title, t]));
    const next: Task[] = breakdown(scaled, course, topicWeightFn(s.twin, course, s), maxChunk).map((t, i) => ({
      ...t,
      id: `${a.id}-t${i}`,
      firstPlannedDate: prev.get(t.title)?.firstPlannedDate ?? null,
      plannedDate: prev.get(t.title)?.plannedDate ?? null,
    }));
    const same = next.length === mine.length && next.every((t, i) => t.title === mine[i]!.title && t.estHours === mine[i]!.estHours);
    if (same) continue;
    changed = true;
    tasks = [...tasks.filter((t) => t.assessmentId !== a.id), ...next];
  }
  return changed ? { ...s, tasks } : s;
}

export interface Adjustment {
  title: string;
  text: string;
  /** Short chip labels for the Plan page (defaults to the title). */
  chips?: string[];
}

/** What the twin changed in the plan, and why: one line each. */
export function twinAdjustments(s: AppState): Adjustment[] {
  const t = s.twin;
  if (!t) return [];
  const out: Adjustment[] = [];
  const short = (a: Assessment) => `${s.courses.find((c) => c.id === a.courseId)?.short ?? ""} ${a.name.split(":")[0]}`.trim();
  const upcoming = s.assessments.filter((a) => a.dateStatus === "fixed" && a.date >= s.today).sort((x, y) => x.date.localeCompare(y.date));

  const buf = internalBufferDays(t);
  const subs = upcoming.filter((a) => BUILD.has(a.kind) && s.tasks.some((x) => x.assessmentId === a.id && x.status === "todo"));
  if (buf > 0 && subs.length) {
    const ex = subs
      .slice(0, 3)
      .map((a) => `${short(a)} by ${formatShort(planDeadline(a, t))} (due ${formatShort(a.date)})`)
      .join(", ");
    out.push({
      title: `Submissions aimed ${buf} day${buf === 1 ? "" : "s"} early`,
      text: `${ex}. ${Math.round(t.behaviour.procrastination * 100)}% of your submission work usually lands in the last 3 days${t.behaviour.eveOfDeadline ? " and a lot of it on the eve" : ""}, so the plan builds in a buffer.`,
    });
  }

  for (const c of s.courses) {
    const exams = upcoming.filter((a) => a.courseId === c.id && EXAM_KINDS.includes(a.kind));
    if (!exams.length) continue;
    const lv = c.topics.map((x) => ({ name: x.name, level: topicLevel(t, c.id, x.name).level }));
    const more = lv.filter((x) => x.level === "beginner").map((x) => x.name);
    const less = lv.filter((x) => x.level === "advanced").map((x) => x.name);
    const tf = targetFactor(t, c.id);
    if (!more.length && !less.length && tf === 1) continue;
    const bits = [
      more.length ? `1.5× time on ${more.join(", ")} (beginner for you)` : "",
      less.length ? `0.7× on ${less.join(", ")} (advanced)` : "",
      tf > 1 ? `+${Math.round((tf - 1) * 100)}% revision hours because you're aiming for ${twinCourse(t, c.id)?.targetGrade}` : "",
    ].filter(Boolean);
    const name = c.short ?? c.title;
    const chips = [
      more.length ? `${name}: ${more.length} beginner topic${more.length === 1 ? "" : "s"} ×1.5` : "",
      less.length ? `${name}: ${less.length} advanced ×0.7` : "",
      tf > 1 ? `${name}: +${Math.round((tf - 1) * 100)}% for target ${twinCourse(t, c.id)?.targetGrade}` : "",
    ].filter(Boolean);
    out.push({ title: `${name} revision`, text: `${bits.join("; ")}.`, chips });
  }

  // Exam predictor: likely topics first, weak + likely flagged.
  for (const c of s.courses) {
    const p = coursePrediction(s, c.id);
    if (!p || !upcoming.some((a) => a.courseId === c.id && EXAM_KINDS.includes(a.kind))) continue;
    const top = p.topics.filter((x) => c.topics.some((ct) => ct.name === x.name)).slice(0, 3);
    if (!top.length) continue;
    const weakLikely = top.filter((x) => topicLevel(t, c.id, x.name).level === "beginner").map((x) => x.name);
    out.push({
      title: `${c.short ?? c.title}: likely exam topics first`,
      text:
        `${top.map((x) => `${x.name} (${Math.round(x.score * 100)}%: ${x.papers} of ${x.ofPapers} papers)`).join(", ")} get up to ${predictionFactor(s, c.id, top[0]!.name).factor}× revision time and come first.` +
        (weakLikely.length ? ` ${weakLikely.join(" and ")}: likely to come, and you're weak here, so revise first.` : ""),
    });
  }

  const f = personalFactor(s).factor;
  const ch = chunkHours(t, f);
  if (ch !== MAX_CHUNK_HOURS) {
    out.push({
      title: "Chunks sized to your sessions",
      text: `Your focused sessions run ~${t.behaviour.sessionLengthMin} min, so revision comes in chunks of ~${ch}h estimated (≈${Math.round(ch * f * 60)} min at your ${f.toFixed(1)}× pace).`,
    });
  }
  if (t.behaviour.preferredStudyTime) {
    out.push({ title: `Best in the ${t.behaviour.preferredStudyTime}`, text: `Today's list puts the hardest task first: start it in the ${t.behaviour.preferredStudyTime}, when you usually get work done.` });
  }
  return out;
}
