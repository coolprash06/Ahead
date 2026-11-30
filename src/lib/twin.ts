// The AI Twin: Ahead's model of one student.
//
// - Lives inside AppState (localStorage). Never stored on a server.
// - Three kinds of fields, tracked in `sources`:
//     "you"      the student said it (onboarding form / free text / Your Twin page)
//     "inferred" the LLM read it out of their free-text situation
//     "usage"    learned from how they use the app (behaviour learner below)
//     "chat"     proposed by the Twin Curator from a doubt-chat session and
//                accepted by the student ("inferred from chat")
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
export const STYLES = ["analogy", "example", "step-by-step", "visual", "formal", "code"] as const;
export type ExplanationStyle = (typeof STYLES)[number];
export const GOALS = ["pass", "grade-up", "top", "catch-up"] as const;
export type Goal = (typeof GOALS)[number];
export type Source = "you" | "inferred" | "usage" | "chat";
export const LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type Level = (typeof LEVELS)[number];
export type CheckVerdict = "understood" | "partly" | "not_yet";

/** What Ahead knows about one topic, keyed `${courseId}:${topic name}` in Twin.topics. */
export interface TopicState {
  /** Set by the student or an accepted Curator proposal; otherwise estimated (topicLevel()). */
  level: Level | null;
  /** Answers to the chat's check questions on this topic. */
  checks: Record<CheckVerdict, number>;
}

/** A Twin Curator suggestion waiting for Accept / Reject. */
export interface TwinProposal {
  id: string;
  courseId: string;
  field: CuratorField;
  /** Topic it is about (levels, weak/strong, confusions); null for student-wide fields. */
  topic: string | null;
  value: string;
  evidence: string;
  confidence: number;
  at: string;
}
export const CURATOR_FIELDS = ["topic_level", "weak_topic", "strong_topic", "recurring_confusion", "approach_worked", "approach_failed", "doubt_phrasing"] as const;
export type CuratorField = (typeof CURATOR_FIELDS)[number];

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
  /** Per-topic understanding, keyed `${courseId}:${topic}`. */
  topics: Record<string, TopicState>;
  /** Which explanation approaches landed (check passed) or failed, across all chats. */
  approaches: { worked: Partial<Record<ExplanationStyle, number>>; failed: Partial<Record<ExplanationStyle, number>> };
  /** Twin Curator proposals not yet accepted or rejected. */
  pending: TwinProposal[];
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
    topics: {},
    approaches: { worked: {}, failed: {} },
    pending: [],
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

/** Topic label for doubts that no course topic clearly covers: logged, never counted toward a topic. */
export const UNMATCHED = "unmatched";

export function logDoubt(t: Twin, d: Omit<DoubtEntry, "at">, phrasing?: Twin["doubts"]["phrasing"]): Twin {
  const log = [...t.doubts.log, { ...d, at: new Date().toISOString() }].slice(-DOUBT_LOG_MAX);
  const topicCounts = d.topic === UNMATCHED ? t.doubts.topicCounts : { ...t.doubts.topicCounts, [d.topic]: (t.doubts.topicCounts[d.topic] ?? 0) + 1 };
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

// ---------------- topic understanding + chat outcomes ----------------

export const topicKey = (courseId: string, topic: string) => `${courseId}:${topic}`;
const same = (a: string, b: string) => {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  return x === y || (x.length > 5 && y.length > 5 && (x.includes(y) || y.includes(x)));
};
const hasTopic = (list: string[], topic: string) => list.some((x) => same(x, topic));

/** Fill fields added after a twin was saved (older localStorage states). */
export function normalizeTwin(t: Twin): Twin {
  return { ...t, topics: t.topics ?? {}, approaches: t.approaches ?? { worked: {}, failed: {} }, pending: t.pending ?? [] };
}

export interface LevelEstimate {
  level: Level;
  why: string;
  source: Source | "estimate";
}

const NO_CHECKS: Record<CheckVerdict, number> = { understood: 0, partly: 0, not_yet: 0 };

/**
 * Understanding level for one topic. A level the student set (or accepted
 * from the Curator) wins; otherwise it is estimated, in order, from: what
 * they marked weak/strong, repeated doubts, check-question results, grades.
 */
export function topicLevel(t: Twin, courseId: string, topic: string): LevelEstimate {
  const key = topicKey(courseId, topic);
  const st = t.topics[key];
  if (st?.level) {
    const src = t.sources[`topics.${key}.level`] ?? "chat";
    return { level: st.level, why: src === "you" ? "You set this level." : "Learned from a chat session (you accepted it).", source: src };
  }
  const tc = twinCourse(t, courseId);
  const asked = t.doubts.log.filter((d) => d.courseId === courseId && same(d.topic, topic)).length;
  const c = st?.checks;
  if (tc && hasTopic(tc.weakTopics, topic)) return { level: "beginner", why: "You marked it as a weak topic.", source: "estimate" };
  if (asked >= RECURRING_AT) return { level: "beginner", why: `You've asked about it ${asked} times.`, source: "estimate" };
  if (c && c.not_yet >= 2 && c.not_yet > c.understood) return { level: "beginner", why: `${c.not_yet} check questions on it haven't landed yet.`, source: "estimate" };
  if (tc && hasTopic(tc.strongTopics, topic)) return { level: "advanced", why: "You marked it as a strong topic.", source: "estimate" };
  if (c && c.understood >= 3 && c.not_yet === 0) return { level: "advanced", why: `You got ${c.understood} check questions on it right.`, source: "estimate" };
  // A course grade alone never says "advanced" on a specific topic: that
  // needs topic evidence (strong topic, passed checks, or the student's word).
  const p = coursePercent(tc);
  if (p != null) {
    const level: Level = p < 55 ? "beginner" : "intermediate";
    return { level, why: `From your grades in this course so far (${p}%).`, source: "estimate" };
  }
  return { level: "intermediate", why: "No signal yet: starting in the middle.", source: "estimate" };
}

/** A check question was judged: count it on the topic and on the approach used. */
export function recordCheck(t: Twin, courseId: string, topic: string, verdict: CheckVerdict, approach: ExplanationStyle | null): Twin {
  const key = topicKey(courseId, topic);
  const prev = t.topics[key] ?? { level: null, checks: NO_CHECKS };
  const topics = { ...t.topics, [key]: { ...prev, checks: { ...prev.checks, [verdict]: prev.checks[verdict] + 1 } } };
  const approaches = { worked: { ...t.approaches.worked }, failed: { ...t.approaches.failed } };
  if (approach && verdict !== "partly") {
    const bucket = verdict === "understood" ? approaches.worked : approaches.failed;
    bucket[approach] = (bucket[approach] ?? 0) + 1;
  }
  return { ...t, topics, approaches, sources: { ...t.sources, approaches: "usage" }, updatedAt: new Date().toISOString() };
}

/** Approaches that landed more often than they failed, and vice versa. */
export function approachSummary(t: Twin): { worked: ExplanationStyle[]; failed: ExplanationStyle[] } {
  const w = t.approaches.worked;
  const f = t.approaches.failed;
  const all = [...new Set([...Object.keys(w), ...Object.keys(f)])] as ExplanationStyle[];
  return {
    worked: all.filter((a) => (w[a] ?? 0) > (f[a] ?? 0)),
    failed: all.filter((a) => (f[a] ?? 0) > (w[a] ?? 0)),
  };
}

/**
 * Structured twin slice for the doubt chat. The server renders only the lines
 * that matter once retrieval knows the topic (ai/chat.ts), so the prompt
 * carries just the retrieved topics' levels.
 */
export interface DoubtSlice {
  styles: ExplanationStyle[];
  depth: Twin["learning"]["depth"];
  mathComfort: number;
  prefersCode: boolean;
  language: string;
  phrasing: Twin["doubts"]["phrasing"];
  weak: string[];
  strong: string[];
  /** topic -> level, for this course's material topics. */
  levels: Record<string, Level>;
  worked: ExplanationStyle[];
  failed: ExplanationStyle[];
}

export function doubtSlice(s: Pick<AppState, "twin">, courseId: string, topicNames: string[]): DoubtSlice | null {
  const t = s.twin;
  if (!t) return null;
  const levels: Record<string, Level> = {};
  for (const n of topicNames) levels[n] = topicLevel(t, courseId, n).level;
  return {
    styles: t.learning.styles,
    depth: t.learning.depth,
    mathComfort: t.learning.mathComfort,
    prefersCode: t.learning.prefersCode,
    language: t.learning.language,
    phrasing: t.doubts.phrasing,
    weak: weakTopics(t, courseId),
    strong: twinCourse(t, courseId)?.strongTopics ?? [],
    levels,
    ...approachSummary(t),
  };
}

// ---------------- Twin Curator proposals ----------------

export type ProposalDraft = Omit<TwinProposal, "id" | "at">;

/** Why a proposal can't be applied (student-edited field, contradiction, no-op), or null if it can. */
export function proposalBlocked(t: Twin, p: ProposalDraft): string | null {
  const tc = twinCourse(t, p.courseId);
  const said = t.sources["academics.courses"] === "you";
  switch (p.field) {
    case "topic_level":
      if (!p.topic || !(LEVELS as readonly string[]).includes(p.value)) return "invalid";
      if (t.sources[`topics.${topicKey(p.courseId, p.topic)}.level`] === "you") return "you set this level";
      return topicLevel(t, p.courseId, p.topic).level === p.value ? "no change" : null;
    case "weak_topic":
      if (!p.topic) return "invalid";
      if (tc && hasTopic(tc.weakTopics, p.topic)) return "already weak";
      return said && tc && hasTopic(tc.strongTopics, p.topic) ? "you listed it as strong" : null;
    case "strong_topic":
      if (!p.topic) return "invalid";
      if (tc && hasTopic(tc.strongTopics, p.topic)) return "already strong";
      return said && tc && hasTopic(tc.weakTopics, p.topic) ? "you listed it as weak" : null;
    case "recurring_confusion":
      if (!p.topic) return "invalid";
      return hasTopic(t.doubts.recurringConfusions, p.topic) ? "already recorded" : null;
    case "approach_worked":
    case "approach_failed":
      return (STYLES as readonly string[]).includes(p.value) ? null : "invalid";
    case "doubt_phrasing":
      if (!["vague", "precise", "conceptual", "procedural"].includes(p.value)) return "invalid";
      if (t.sources["doubts.phrasing"] === "you") return "you set this";
      return t.doubts.phrasing === p.value ? "no change" : null;
  }
}

/** Apply an accepted proposal. Lists are only added to; the student's own entries are never removed. */
export function applyProposal(t: Twin, p: TwinProposal): Twin {
  const pending = t.pending.filter((x) => x.id !== p.id);
  if (proposalBlocked(t, p)) return { ...t, pending };
  const sources = { ...t.sources };
  let next: Twin = { ...t, pending };
  const topic = p.topic ?? "";
  const editCourse = (fn: (c: TwinCourse) => TwinCourse) => {
    const cur = twinCourse(t, p.courseId);
    const base: TwinCourse = cur ?? { courseId: p.courseId, grades: [], targetGrade: null, confidence: null, weakTopics: [], strongTopics: [], notes: "" };
    const courses = cur ? t.academics.courses.map((c) => (c.courseId === p.courseId ? fn(c) : c)) : [...t.academics.courses, fn(base)];
    next = { ...next, academics: { ...next.academics, courses } };
  };
  switch (p.field) {
    case "topic_level": {
      const key = topicKey(p.courseId, topic);
      const prev = t.topics[key] ?? { level: null, checks: NO_CHECKS };
      next = { ...next, topics: { ...t.topics, [key]: { ...prev, level: p.value as Level } } };
      sources[`topics.${key}.level`] = "chat";
      break;
    }
    case "weak_topic":
      editCourse((c) => ({ ...c, weakTopics: [...c.weakTopics, topic], strongTopics: c.strongTopics.filter((x) => !same(x, topic)) }));
      sources[`academics.courses.${p.courseId}.weakTopics.${topic}`] = "chat";
      break;
    case "strong_topic":
      editCourse((c) => ({ ...c, strongTopics: [...c.strongTopics, topic], weakTopics: c.weakTopics.filter((x) => !same(x, topic)) }));
      sources[`academics.courses.${p.courseId}.strongTopics.${topic}`] = "chat";
      break;
    case "recurring_confusion":
      next = { ...next, doubts: { ...t.doubts, recurringConfusions: [...t.doubts.recurringConfusions, topic] } };
      sources[`doubts.recurringConfusions.${topic}`] = "chat";
      break;
    case "approach_worked":
    case "approach_failed": {
      const k = p.field === "approach_worked" ? "worked" : "failed";
      const a = p.value as ExplanationStyle;
      next = { ...next, approaches: { ...t.approaches, [k]: { ...t.approaches[k], [a]: (t.approaches[k][a] ?? 0) + 2 } } };
      sources[`approaches.${k}.${a}`] = "chat";
      break;
    }
    case "doubt_phrasing":
      next = { ...next, doubts: { ...t.doubts, phrasing: p.value as Twin["doubts"]["phrasing"] } };
      sources["doubts.phrasing"] = "chat";
      break;
  }
  return { ...next, sources, updatedAt: new Date().toISOString() };
}

/** Twin slice for the Curator: only the fields it may propose, for the topics discussed, plus what's locked. */
export function curatorContext(t: Twin, courseId: string, topics: string[]): { twin: string; locked: string[] } {
  const tc = twinCourse(t, courseId);
  const lines = topics.map((x) => `${x}: ${topicLevel(t, courseId, x).level}`);
  const out = [`Levels: ${lines.join("; ") || "none yet"}.`];
  if (tc?.weakTopics.length) out.push(`Weak: ${tc.weakTopics.join("; ")}.`);
  if (tc?.strongTopics.length) out.push(`Strong: ${tc.strongTopics.join("; ")}.`);
  if (t.doubts.recurringConfusions.length) out.push(`Recurring confusions: ${t.doubts.recurringConfusions.join("; ")}.`);
  const a = approachSummary(t);
  out.push(`Preferred styles: ${t.learning.styles.join(", ")}. Worked: ${a.worked.join(", ") || "-"}. Failed: ${a.failed.join(", ") || "-"}.`);
  if (t.doubts.phrasing) out.push(`Doubt phrasing: ${t.doubts.phrasing}.`);
  const locked: string[] = [];
  for (const x of topics) if (t.sources[`topics.${topicKey(courseId, x)}.level`] === "you") locked.push(`level of ${x}`);
  if (t.sources["academics.courses"] === "you") locked.push("removing the student's own weak/strong topics");
  if (t.sources["doubts.phrasing"] === "you") locked.push("doubt_phrasing");
  return { twin: out.join("\n"), locked };
}

export function rejectProposal(t: Twin, id: string): Twin {
  return { ...t, pending: t.pending.filter((x) => x.id !== id) };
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
