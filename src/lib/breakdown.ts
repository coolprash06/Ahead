// Turns an assessment into small, ordered, hour-sized tasks.
// Deterministic and template-based: the LLM extracts WHAT is due; this file
// decides HOW to split it, so the plan is predictable and explainable.

import type { Assessment, AssessmentKind, Course, Task } from "./types";
import { EXAM_KINDS } from "./types";
import { round1 } from "./rng";

/**
 * Max estimated hours in one task. 1.5h x a typical 1.3-1.4 personal factor
 * is ~2h, which fits the smallest weekday budget, so days aren't overbooked.
 */
export const MAX_CHUNK_HOURS = 1.5;

/** Hours of effort per 1% of grade weight, by kind (before personal correction). */
const HOURS_PER_PERCENT: Record<AssessmentKind, number> = {
  assignment: 1.0,
  project: 1.2,
  lab: 0.6,
  quiz: 0.5,
  tutorial: 0.5,
  midsem: 0.4,
  compre: 0.3,
};

const MIN_HOURS: Record<AssessmentKind, number> = {
  assignment: 4,
  project: 8,
  lab: 2,
  quiz: 2.5,
  tutorial: 2,
  midsem: 8,
  compre: 10,
};

/** Default effort estimate when the handout doesn't say. */
export function estimateHours(kind: AssessmentKind, weightage: number): number {
  return round1(Math.max(MIN_HOURS[kind], weightage * HOURS_PER_PERCENT[kind]));
}

/** Steps for build-and-submit work, as fractions of total effort. */
const BUILD_STEPS: [string, number][] = [
  ["Read the spec and plan the approach", 0.1],
  ["Build the core", 0.4],
  ["Finish the remaining parts", 0.25],
  ["Test and debug", 0.15],
  ["Write up and submit", 0.1],
];

function splitIntoChunks(title: string, hours: number, maxChunk = MAX_CHUNK_HOURS): { title: string; hours: number }[] {
  const n = Math.max(1, Math.ceil(hours / maxChunk - 1e-9));
  if (n === 1) return [{ title, hours: round1(hours) }];
  return Array.from({ length: n }, (_, i) => ({
    title: `${title} (${i + 1}/${n})`,
    hours: round1(hours / n),
  }));
}

/**
 * Break an assessment into tasks. Exams/quizzes become per-topic revision
 * chunks (weighted by `topicWeight`, which the exam predictor can supply)
 * followed by a past-paper practice session; build work follows BUILD_STEPS.
 */
export function breakdown(
  a: Assessment,
  course: Course,
  topicWeight?: (topicId: string) => number,
  /** Max estimated hours per revision chunk (the twin's session length); default MAX_CHUNK_HOURS. */
  maxChunk?: number,
): Omit<Task, "id">[] {
  const parts: { title: string; hours: number; topicId?: string }[] = [];

  if (EXAM_KINDS.includes(a.kind)) {
    const topics = course.topics.filter((t) => a.topicIds.includes(t.id));
    const practiceHours = a.kind === "midsem" || a.kind === "compre" ? Math.min(3, a.estHours * 0.2) : 0;
    const revisionHours = a.estHours - practiceHours;
    if (topics.length === 0) {
      parts.push(...splitIntoChunks(`Revise for ${a.name}`, revisionHours));
    } else {
      const w = topics.map((t) => (topicWeight ? topicWeight(t.id) : t.lectures));
      const total = w.reduce((s, x) => s + x, 0) || 1;
      // Highest-weight topics first: they get revised earliest.
      const order = topics.map((t, i) => ({ t, w: w[i] })).sort((x, y) => y.w - x.w);
      for (const { t, w: wi } of order) {
        const h = Math.max(0.5, (revisionHours * wi) / total);
        for (const c of splitIntoChunks(`Revise ${t.name}`, h, maxChunk)) parts.push({ ...c, topicId: t.id });
      }
    }
    if (practiceHours > 0) parts.push(...splitIntoChunks("Timed past-paper practice", practiceHours));
  } else {
    // AI-generated steps when available (specific to this assignment), else a generic template.
    const steps: [string, number][] = a.steps?.length
      ? a.steps.map((st) => [st.title, st.share])
      : BUILD_STEPS;
    const total = steps.reduce((x, [, f]) => x + f, 0) || 1;
    for (const [title, frac] of steps) parts.push(...splitIntoChunks(title, (a.estHours * frac) / total));
  }

  return parts.map((p, seq) => ({
    assessmentId: a.id,
    title: p.title,
    estHours: p.hours,
    plannedDate: null,
    firstPlannedDate: null,
    status: "todo" as const,
    deferCount: 0,
    topicId: p.topicId,
    seq,
  }));
}
