// The AI Twin: Ahead's model of one student.
//
// - Lives inside AppState (localStorage). Never stored on a server.
// - Three kinds of fields, tracked in `sources`:
//     "you"      the student said it (onboarding form / free text / Your Twin page)
//     "inferred" the LLM read it out of their free-text situation
//     "usage"    learned from how they use the app (behaviour learner below)
// - Other features never read the whole twin: they call getTwinContext(purpose)
//   and get a short text slice with only the fields that purpose needs. That
//   slice is the only twin data that leaves the browser (in that one request).

import { dayOfWeek, diffDays, type ISODate } from "./dates";
import { personalFactor } from "./personal";
import type { AppState, Assessment, Task } from "./types";

export const GRADES = ["A", "A-", "B", "B-", "C", "C-", "D", "E"] as const;
export type Grade = (typeof GRADES)[number];
export const STUDY_TIMES = ["morning", "afternoon", "evening", "night"] as const;
export type StudyTime = (typeof STUDY_TIMES)[number];
export const STYLES = ["analogy", "example", "step-by-step", "visual", "formal"] as const;
export type ExplanationStyle = (typeof STYLES)[number];
export const GOALS = ["pass", "grade-up", "top", "catch-up"] as const;
export type Goal = (typeof GOALS)[number];
export type Source = "you" | "inferred" | "usage";

export interface GradeEntry {
  component: string; // "Midsem"
  score: number;
  outOf: number;
}

export interface TwinCourse {
  courseId: string;
  grades: GradeEntry[];
  targetGrade: Grade | null;
  /** Self-rated, 1 (lost) .. 5 (on top of it). */
  confidence: number | null;
  weakTopics: string[];
  strongTopics: string[];
  notes: string;
}

export interface DoubtEntry {
  at: string; // ISO timestamp
  courseId: string;
  topic: string;
  question: string;
}

export interface Twin {
  version: 1;
  updatedAt: string;
  context: {
    weekOfSemester: number | null;
    onboardedOn: ISODate;
    /** The student's own words, kept so they can re-run onboarding. */
    situation: string;
  };
  academics: {
    cgpa: number | null;
    targetCgpa: number | null;
    courses: TwinCourse[];
  };
  behaviour: {
    /** 0..1: share of submission work done in the last 3 days before the deadline. */
    procrastination: number;
    eveOfDeadline: boolean;
    preferredStudyTime: StudyTime | null;
    /** Typical focused session, minutes. */
    sessionLengthMin: number;
    /** 0..1: tasks done on the day they were first planned for. */
    adherence: number;
    /** Actual / estimated hours (personal.ts). */
    estimateFactor: number;
    /** Average times a task gets pushed back. */
    deferralRate: number;
    weekendWorker: boolean;
    /** How many completed tasks the usage-learned numbers are based on. */
    basedOnTasks: number;
  };
  learning: {
    styles: ExplanationStyle[];
    depth: "short" | "detailed";
    prefersCode: boolean;
    /** 1..5 */
    mathComfort: number;
    language: string;
  };
  doubts: {
    log: DoubtEntry[];
    topicCounts: Record<string, number>;
    phrasing: "vague" | "precise" | "conceptual" | "procedural" | null;
    /** Topics asked about RECURRING_AT+ times: treated as weak topics. */
    recurringConfusions: string[];
  };
  goals: {
    primary: Goal;
    hoursPerWeek: number | null;
    constraints: string[];
  };
  /** Submission tasks ticked with / without screenshot proof (feature 4). */
  proof: { verified: number; withoutProof: number };
  /** Provenance per field path, e.g. "behaviour.procrastination" -> "usage". */
  sources: Record<string, Source>;
}

const DOUBT_LOG_MAX = 50;
export const RECURRING_AT = 3;
/** Below this many completed tasks, usage doesn't override what the student said. */
const MIN_TASKS_TO_LEARN = 5;

export function emptyTwin(today: ISODate): Twin {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    context: { weekOfSemester: null, onboardedOn: today, situation: "" },
    academics: { cgpa: null, targetCgpa: null, courses: [] },
    behaviour: {
      procrastination: 0.5,
      eveOfDeadline: false,
      preferredStudyTime: null,
      sessionLengthMin: 60,
      adherence: 0.7,
      estimateFactor: 1,
      deferralRate: 0,
      weekendWorker: false,
      basedOnTasks: 0,
    },
    learning: { styles: ["example"], depth: "short", prefersCode: false, mathComfort: 3, language: "English" },
    doubts: { log: [], topicCounts: {}, phrasing: null, recurringConfusions: [] },
    goals: { primary: "grade-up", hoursPerWeek: null, constraints: [] },
    proof: { verified: 0, withoutProof: 0 },
    sources: {},
  };
}

export function twinCourse(t: Twin, courseId: string): TwinCourse | undefined {
  return t.academics.courses.find((c) => c.courseId === courseId);
}

/** Percent scored so far in a course (null if no grades entered). */
export function coursePercent(c: TwinCourse | undefined): number | null {
  if (!c || !c.grades.length) return null;
  const s = c.grades.reduce((a, g) => a + g.score, 0);
  const o = c.grades.reduce((a, g) => a + g.outOf, 0);
  return o > 0 ? Math.round((s / o) * 100) : null;
}

/** Weak topics = what the student said + what keeps coming up in doubts. */
export function weakTopics(t: Twin, courseId?: string): string[] {
  const said = t.academics.courses.filter((c) => !courseId || c.courseId === courseId).flatMap((c) => c.weakTopics);
  const asked = t.doubts.log.filter((d) => !courseId || d.courseId === courseId).map((d) => d.topic);
  const recurring = t.doubts.recurringConfusions.filter((x) => asked.includes(x));
  return [...new Set([...said, ...recurring])];
}

// ---------------- behaviour learner (usage -> twin) ----------------

const BUILD_KINDS = new Set(["assignment", "project", "lab"]);

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function hourToTime(h: number): StudyTime {
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 17) return "afternoon";
  if (h >= 17 && h < 22) return "evening";
  return "night";
}

export interface LearnedBehaviour {
  behaviour: Twin["behaviour"];
  /** Plain-English evidence per field, for the Your Twin page. */
  evidence: Partial<Record<keyof Twin["behaviour"], string>>;
}

/** Pure: recompute the usage-learned behaviour fields from the task history. */
export function learnBehaviour(s: Pick<AppState, "tasks" | "assessments" | "today">, prev: Twin["behaviour"]): LearnedBehaviour {
  const byId = new Map<string, Assessment>(s.assessments.map((a) => [a.id, a]));
  const done = s.tasks.filter((t): t is Task & { doneDate: ISODate } => t.status === "done" && !!t.doneDate);
  const evidence: LearnedBehaviour["evidence"] = {};
  const b = { ...prev, basedOnTasks: done.length };
  if (done.length < MIN_TASKS_TO_LEARN) return { behaviour: b, evidence };

  // Procrastination: of the hours spent on submissions, how many landed in the last 3 days.
  const sub = done.filter((t) => BUILD_KINDS.has(byId.get(t.assessmentId)?.kind ?? ""));
  if (sub.length >= 3) {
    const hrs = (t: Task) => t.actualHours ?? t.estHours;
    const total = sub.reduce((a, t) => a + hrs(t), 0);
    const late = sub.filter((t) => diffDays(t.doneDate, byId.get(t.assessmentId)!.date) <= 3).reduce((a, t) => a + hrs(t), 0);
    const eve = sub.filter((t) => diffDays(t.doneDate, byId.get(t.assessmentId)!.date) <= 1).reduce((a, t) => a + hrs(t), 0);
    b.procrastination = Math.round((late / total) * 100) / 100;
    b.eveOfDeadline = eve / total >= 0.25;
    evidence.procrastination = `${Math.round(b.procrastination * 100)}% of your submission work happened in the last 3 days before the deadline.`;
    evidence.eveOfDeadline = `${Math.round((eve / total) * 100)}% of it was done the day before or on the deadline.`;
  }

  // Adherence: done on the day it was first planned for.
  const planned = done.filter((t) => t.firstPlannedDate);
  if (planned.length) {
    const onDay = planned.filter((t) => t.doneDate === t.firstPlannedDate).length;
    b.adherence = Math.round((onDay / planned.length) * 100) / 100;
    evidence.adherence = `${onDay} of ${planned.length} tasks were done on the day first planned.`;
  }

  // Deferrals across everything that has been scheduled at least once.
  const scheduled = s.tasks.filter((t) => t.firstPlannedDate && t.firstPlannedDate <= s.today);
  if (scheduled.length) {
    const pushes = scheduled.reduce((a, t) => a + t.deferCount, 0);
    b.deferralRate = Math.round((pushes / scheduled.length) * 100) / 100;
    evidence.deferralRate = `${pushes} push-backs over ${scheduled.length} scheduled tasks.`;
  }

  const pf = personalFactor(s);
  b.estimateFactor = pf.factor;
  evidence.estimateFactor = pf.reason;

  // Session length: typical time one task (one sitting) actually took.
  b.sessionLengthMin = Math.round((median(done.map((t) => t.actualHours ?? t.estHours)) * 60) / 15) * 15 || prev.sessionLengthMin;
  evidence.sessionLengthMin = `Median time a task actually took you, over ${done.length} tasks.`;

  const weekendHrs = done.filter((t) => [0, 6].includes(dayOfWeek(t.doneDate))).reduce((a, t) => a + (t.actualHours ?? t.estHours), 0);
  const allHrs = done.reduce((a, t) => a + (t.actualHours ?? t.estHours), 0);
  b.weekendWorker = allHrs > 0 && weekendHrs / allHrs >= 0.4;
  evidence.weekendWorker = `${Math.round((weekendHrs / Math.max(allHrs, 0.1)) * 100)}% of your hours were on weekends.`;

  // Time of day: only from tasks ticked live in the app (doneHour recorded).
  const hours = done.map((t) => t.doneHour).filter((h): h is number => typeof h === "number");
  if (hours.length >= MIN_TASKS_TO_LEARN) {
    const counts = new Map<StudyTime, number>();
    for (const h of hours) counts.set(hourToTime(h), (counts.get(hourToTime(h)) ?? 0) + 1);
    b.preferredStudyTime = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]![0];
    evidence.preferredStudyTime = `Most of your last ${hours.length} tasks were ticked off in the ${b.preferredStudyTime}.`;
  }

  return { behaviour: b, evidence };
}

const USAGE_FIELDS = ["procrastination", "eveOfDeadline", "adherence", "deferralRate", "estimateFactor", "sessionLengthMin", "weekendWorker", "preferredStudyTime"] as const;

/** Refresh usage-learned fields, unless the student pinned that field themselves. */
export function refreshTwin(s: AppState): AppState {
  if (!s.twin) return s;
  const { behaviour } = learnBehaviour(s, s.twin.behaviour);
  if (behaviour.basedOnTasks < MIN_TASKS_TO_LEARN) return s;
  const next = { ...s.twin.behaviour, basedOnTasks: behaviour.basedOnTasks };
  const sources = { ...s.twin.sources };
  for (const f of USAGE_FIELDS) {
    if (sources[`behaviour.${f}`] === "you") continue; // student's edit wins
    (next as Record<string, unknown>)[f] = behaviour[f];
    sources[`behaviour.${f}`] = "usage";
  }
  if (JSON.stringify(next) === JSON.stringify(s.twin.behaviour)) return s;
  return { ...s, twin: { ...s.twin, behaviour: next, sources, updatedAt: new Date().toISOString() } };
}

// ---------------- doubts (doubt chat -> twin) ----------------

export function logDoubt(t: Twin, d: Omit<DoubtEntry, "at">, phrasing?: Twin["doubts"]["phrasing"]): Twin {
  const log = [...t.doubts.log, { ...d, at: new Date().toISOString() }].slice(-DOUBT_LOG_MAX);
  const topicCounts = { ...t.doubts.topicCounts, [d.topic]: (t.doubts.topicCounts[d.topic] ?? 0) + 1 };
  const recurringConfusions = Object.entries(topicCounts)
    .filter(([, n]) => n >= RECURRING_AT)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
  return {
    ...t,
    doubts: { log, topicCounts, recurringConfusions, phrasing: phrasing ?? t.doubts.phrasing },
    sources: { ...t.sources, "doubts.phrasing": phrasing ? "usage" : (t.sources["doubts.phrasing"] ?? "usage") },
    updatedAt: new Date().toISOString(),
  };
}

// ---------------- getTwinContext(purpose) ----------------

export type TwinPurpose = "doubt" | "roadmap" | "predictor" | "steps" | "proof";

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The ONLY way twin data reaches an LLM prompt: a short text slice with just
 * the fields `purpose` needs. Kept small (~60-150 tokens) for Groq's free tier.
 */
export function getTwinContext(s: Pick<AppState, "twin" | "courses">, purpose: TwinPurpose, courseId?: string): string {
  const t = s.twin;
  if (!t) return "";
  const name = (id: string) => s.courses.find((c) => c.id === id)?.title ?? id;
  const tc = courseId ? twinCourse(t, courseId) : undefined;
  const weak = weakTopics(t, courseId);
  const lines: string[] = [];

  switch (purpose) {
    case "doubt": {
      lines.push(`Explain using: ${t.learning.styles.join(", ")}. Length: ${t.learning.depth}.`);
      lines.push(`Math comfort ${t.learning.mathComfort}/5${t.learning.prefersCode ? "; likes code snippets" : ""}. Language: ${t.learning.language}.`);
      if (weak.length) lines.push(`Known weak topics: ${weak.join("; ")}.`);
      if (tc?.strongTopics.length) lines.push(`Comfortable with: ${tc.strongTopics.join("; ")} (good anchors for analogies).`);
      if (t.doubts.phrasing) lines.push(`Their questions tend to be ${t.doubts.phrasing}.`);
      break;
    }
    case "predictor": {
      if (weak.length) lines.push(`Student's weak topics: ${weak.join("; ")}.`);
      if (tc?.strongTopics.length) lines.push(`Strong: ${tc.strongTopics.join("; ")}.`);
      if (tc?.targetGrade) lines.push(`Target grade: ${tc.targetGrade}.`);
      break;
    }
    case "roadmap": {
      const b = t.behaviour;
      lines.push(`Procrastination ${pct(b.procrastination)}${b.eveOfDeadline ? " (often works on the eve)" : ""}; adherence ${pct(b.adherence)}; estimates x${b.estimateFactor}; session ${b.sessionLengthMin} min.`);
      if (b.preferredStudyTime) lines.push(`Prefers studying in the ${b.preferredStudyTime}.`);
      if (t.academics.cgpa != null) lines.push(`CGPA ${t.academics.cgpa}${t.academics.targetCgpa ? ` -> target ${t.academics.targetCgpa}` : ""}. Goal: ${t.goals.primary}.`);
      for (const c of t.academics.courses) {
        const p = coursePercent(c);
        lines.push(`${name(c.courseId)}: ${p != null ? `${p}% so far` : "no grades yet"}${c.targetGrade ? `, target ${c.targetGrade}` : ""}${c.weakTopics.length ? `, weak: ${c.weakTopics.join("; ")}` : ""}.`);
      }
      if (t.goals.constraints.length) lines.push(`Constraints: ${t.goals.constraints.join("; ")}.`);
      break;
    }
    case "steps": {
      lines.push(`Typical session ${t.behaviour.sessionLengthMin} min.${t.behaviour.eveOfDeadline ? " Tends to leave work to the last day: make the first step small and easy to start." : ""}`);
      break;
    }
    case "proof":
      break; // the screenshot check needs nothing about the student
  }
  return lines.join("\n");
}

// ---------------- roadmap inputs (twin -> planner) ----------------

/**
 * Days to pull a submission's internal deadline forward, from how late this
 * student usually works. 0 for students who start early; up to 4 for the
 * eve-of-deadline type. Shown to the student with its reason.
 */
export function internalBufferDays(t: Twin | undefined): number {
  if (!t) return 0;
  const p = t.behaviour.procrastination;
  return t.behaviour.eveOfDeadline ? Math.min(4, 2 + Math.round(p * 2)) : p >= 0.4 ? 1 : 0;
}

// ---------------- demo twin ----------------

/** Twin for the seeded demo student (week ~11, bombed OS midsem). Behaviour is then learned from the seed history. */
export function demoTwin(today: ISODate): Twin {
  const t = emptyTwin(today);
  return {
    ...t,
    context: {
      weekOfSemester: 11,
      onboardedOn: today,
      situation:
        "Week 11. Bombed the OS midsem (14/30), synchronization and deadlocks went badly. PPL midsem was okay. Haven't really started the PPL interpreter. TOC pumping lemma still confuses me. I usually do assignments the night before. Want to get my CGPA from 7.4 to 8.",
    },
    academics: {
      cgpa: 7.4,
      targetCgpa: 8.0,
      courses: [
        { courseId: "os", grades: [{ component: "Quiz 1", score: 3, outOf: 5 }, { component: "Assignment 1", score: 6.5, outOf: 8 }, { component: "Midsem", score: 14, outOf: 30 }, { component: "Lab evaluation", score: 4, outOf: 5 }], targetGrade: "B", confidence: 2, weakTopics: ["Synchronization", "Deadlocks"], strongTopics: ["Processes and threads"], notes: "Bombed the midsem." },
        { courseId: "ppl", grades: [{ component: "Assignment 1", score: 5, outOf: 6 }, { component: "Quiz 1", score: 5, outOf: 7 }, { component: "Midsem", score: 19, outOf: 30 }], targetGrade: "A-", confidence: 3, weakTopics: ["Type systems and type inference"], strongTopics: ["Functional programming in Racket"], notes: "" },
        { courseId: "toc", grades: [{ component: "Tutorial test 1", score: 3.5, outOf: 5 }, { component: "Midsem", score: 21, outOf: 30 }, { component: "Tutorial test 2", score: 3, outOf: 5 }], targetGrade: "B", confidence: 3, weakTopics: ["Regular expressions and the pumping lemma"], strongTopics: ["DFA and NFA"], notes: "" },
        { courseId: "llm", grades: [{ component: "Quiz 1", score: 8, outOf: 10 }], targetGrade: "A", confidence: 4, weakTopics: ["Attention and the transformer"], strongTopics: ["Tokenization"], notes: "Favourite course." },
      ],
    },
    learning: { styles: ["analogy", "example"], depth: "short", prefersCode: true, mathComfort: 2, language: "English" },
    goals: { primary: "grade-up", hoursPerWeek: 25, constraints: [] },
    sources: {
      "academics.cgpa": "you",
      "academics.targetCgpa": "you",
      "academics.courses": "you",
      "context.weekOfSemester": "inferred",
      "learning.styles": "you",
      "learning.depth": "you",
      "learning.mathComfort": "inferred",
      "goals.primary": "inferred",
    },
  };
}
