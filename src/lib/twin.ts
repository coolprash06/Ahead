// The AI Twin: Ahead's model of one student.
//
// - Lives inside AppState (localStorage). Never stored on a server.
// - Three kinds of fields, tracked in `sources`:
//     "you"      the student said it (onboarding form / free text / Your Twin page)
//     "inferred" the LLM read it out of their free-text situation
//     "usage"    learned from how they use the app (behaviour learner below)
//     "chat"     proposed by the Twin Curator from a doubt-chat session and
//                accepted by the student ("inferred from chat")
// - Two layers: GLOBAL defaults (learning style, depth, maths comfort, phrasing…) and a
//   per-SUBJECT profile (TwinCourse.profile) that overrides them for one subject:
//   strength, explanation style/length/maths, recurring confusions, approaches that
//   worked/failed there, phrasing. Notes quality is measured from the material
//   (notesCoverage in rag/courses.ts), never guessed. Readers resolve subject first,
//   then global (effectiveLearning / approachSummary(t, courseId)).
// - The Curator only ever writes into the profile of the subject the chat was about.
// - Other features never read the whole twin: they call getTwinContext(purpose, courseId)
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
export const STYLE_LABEL: Record<ExplanationStyle, string> = {
  analogy: "analogies",
  example: "worked examples",
  "step-by-step": "step-by-step walkthroughs",
  visual: "visual descriptions",
  formal: "formal definitions",
  code: "code snippets",
};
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

/** How the student is doing in a subject overall (drives the default pitch of explanations). */
export const STRENGTHS = ["weak", "weak-to-intermediate", "intermediate", "strong"] as const;
export type Strength = (typeof STRENGTHS)[number];
export type Phrasing = "vague" | "precise" | "conceptual" | "procedural";
export type ApproachCounts = { worked: Partial<Record<ExplanationStyle, number>>; failed: Partial<Record<ExplanationStyle, number>> };

/**
 * Per-subject layer of the twin. Every null / empty field falls back to the global default
 * (Twin.learning, Twin.approaches, Twin.doubts.phrasing). Provenance lives in Twin.sources under
 * `academics.courses.<id>.profile.<field>`.
 */
export interface SubjectProfile {
  /** null = estimated from grades (subjectStrength()). */
  strength: Strength | null;
  styles: ExplanationStyle[] | null;
  depth: "short" | "detailed" | null;
  mathComfort: number | null;
  phrasing: Phrasing | null;
  /** Topics of THIS subject asked about RECURRING_AT+ times, or accepted from the Curator. */
  recurringConfusions: string[];
  /** Check-question outcomes per explanation approach, in this subject's chats only. */
  approaches: ApproachCounts;
  /** "Works for me / doesn't" set by the student for this subject. */
  approachPins: Partial<Record<ExplanationStyle, "worked" | "failed">>;
}

export function blankProfile(): SubjectProfile {
  return { strength: null, styles: null, depth: null, mathComfort: null, phrasing: null, recurringConfusions: [], approaches: { worked: {}, failed: {} }, approachPins: {} };
}

export interface TwinCourse {
  courseId: string;
  /** Per-subject overrides of the global defaults (normalizeTwin fills it for older states). */
  profile: SubjectProfile;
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
  /** Why a field has its value, for "you told us" / "inferred" fields (e.g. a quote from the situation text). */
  reasons: Record<string, string>;
  /** Field paths the student edited on the Your Twin page (-> ISO time). Shown as "set by you"; never overwritten. */
  edited: Record<string, string>;
  /** Accepted / rejected Twin Curator proposals, newest last: the "What Ahead has learned" timeline. */
  history: CuratorEvent[];
  /** One-sentence AI summary of the student, cached until the student refreshes it. */
  summary: { text: string; at: string } | null;
  /** Approaches the student said work / don't work for them: these beat the chat's counts. */
  approachPins: Partial<Record<ExplanationStyle, "worked" | "failed">>;
  /** Papers the student marked "discussed in detail in class", per course (paper slugs). Others: abstract only. */
  detailedPapers: Record<string, string[]>;
}

export interface CuratorEvent extends TwinProposal {
  outcome: "accepted" | "rejected";
  decidedAt: string;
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
    reasons: {},
    edited: {},
    history: [],
    summary: null,
    approachPins: {},
    detailedPapers: {},
  };
}

export function twinCourse(t: Twin, courseId: string): TwinCourse | undefined {
  return t.academics.courses.find((c) => c.courseId === courseId);
}

/** The subject's profile (blank = everything falls back to the global defaults). */
export function subjectProfile(t: Twin, courseId: string): SubjectProfile {
  return twinCourse(t, courseId)?.profile ?? blankProfile();
}

export const profilePath = (courseId: string, key: string) => `academics.courses.${courseId}.profile.${key}`;

/** Overall strength in a subject: what the student said / accepted, else from grades. */
export function subjectStrength(t: Twin, courseId: string): { level: Strength; why: string; tag: SourceTag } {
  const pr = subjectProfile(t, courseId);
  const path = profilePath(courseId, "strength");
  if (pr.strength) return { level: pr.strength, why: t.reasons[path] ?? (t.sources[path] === "chat" ? "From a chat session (you accepted it)." : "You set this."), tag: sourceTag(t, path) };
  const p = coursePercent(twinCourse(t, courseId));
  if (p == null) return { level: "intermediate", why: "No grades or chats yet: starting in the middle.", tag: "default" };
  const level: Strength = p < 50 ? "weak" : p < 65 ? "weak-to-intermediate" : p < 80 ? "intermediate" : "strong";
  return { level, why: `From your grades in this subject so far (${p}%).`, tag: "you told us" };
}

/** Learning preferences for one subject: the subject's override where set, else the global default. */
export interface EffectiveLearning {
  styles: ExplanationStyle[];
  depth: "short" | "detailed";
  mathComfort: number;
  prefersCode: boolean;
  language: string;
  phrasing: Phrasing | null;
  /** Which fields came from the subject profile (the rest are global defaults). */
  fromSubject: ("styles" | "depth" | "mathComfort" | "phrasing")[];
}

export function effectiveLearning(t: Twin, courseId?: string): EffectiveLearning {
  const pr = courseId ? subjectProfile(t, courseId) : blankProfile();
  const fromSubject: EffectiveLearning["fromSubject"] = [];
  const pick = <V,>(k: EffectiveLearning["fromSubject"][number], sub: V | null, glob: V): V => {
    const has = sub !== null && !(Array.isArray(sub) && !sub.length);
    if (has) fromSubject.push(k);
    return has ? (sub as V) : glob;
  };
  return {
    styles: pick("styles", pr.styles, t.learning.styles),
    depth: pick("depth", pr.depth, t.learning.depth),
    mathComfort: pick("mathComfort", pr.mathComfort, t.learning.mathComfort),
    phrasing: pick("phrasing", pr.phrasing, t.doubts.phrasing),
    prefersCode: t.learning.prefersCode,
    language: t.learning.language,
    fromSubject,
  };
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
  const cs = t.academics.courses.filter((c) => !courseId || c.courseId === courseId);
  const said = cs.flatMap((c) => c.weakTopics);
  // Recurring confusions are per subject, so one subject's never mark another's topics weak.
  const recurring = cs.flatMap((c) => c.profile?.recurringConfusions ?? []);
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
  // A list or field the student edited stays exactly as they left it.
  const recurringConfusions =
    t.sources["doubts.recurringConfusions"] === "you"
      ? t.doubts.recurringConfusions
      : Object.entries(topicCounts)
          .filter(([, n]) => n >= RECURRING_AT)
          .sort((a, b) => b[1] - a[1])
          .map(([k]) => k);
  if (t.sources["doubts.phrasing"] === "you") phrasing = undefined;
  // Per subject: topics of THIS subject asked RECURRING_AT+ times (kept as-is if the student edited the list).
  let academics = t.academics;
  if (d.topic !== UNMATCHED && t.sources[profilePath(d.courseId, "recurringConfusions")] !== "you") {
    const counts = new Map<string, number>();
    for (const x of log) if (x.courseId === d.courseId && x.topic !== UNMATCHED) counts.set(x.topic, (counts.get(x.topic) ?? 0) + 1);
    const fromLog = [...counts.entries()].filter(([, n]) => n >= RECURRING_AT).map(([k]) => k);
    academics = withProfile(t, d.courseId, (pr) => ({ ...pr, recurringConfusions: [...new Set([...pr.recurringConfusions, ...fromLog])] })).academics;
  }
  return {
    ...t,
    academics,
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
  return {
    ...t,
    topics: t.topics ?? {},
    approaches: t.approaches ?? { worked: {}, failed: {} },
    pending: t.pending ?? [],
    reasons: t.reasons ?? {},
    edited: t.edited ?? {},
    history: t.history ?? [],
    summary: t.summary ?? null,
    approachPins: t.approachPins ?? {},
    detailedPapers: t.detailedPapers ?? {},
    academics: { ...t.academics, courses: t.academics.courses.map((c) => ({ ...c, profile: { ...blankProfile(), ...(c.profile ?? {}) } })) },
  };
}

/** Update (creating if needed) one subject's TwinCourse + profile. */
function withProfile(t: Twin, courseId: string, fn: (pr: SubjectProfile) => SubjectProfile): Twin {
  const cur = twinCourse(t, courseId);
  const base = cur ?? blankCourse(courseId);
  const next = { ...base, profile: fn(base.profile ?? blankProfile()) };
  const courses = cur ? t.academics.courses.map((c) => (c.courseId === courseId ? next : c)) : [...t.academics.courses, next];
  return { ...t, academics: { ...t.academics, courses } };
}

/** Mark a paper as discussed in detail in class (its full text becomes searchable) or back to abstract-only. */
export function setPaperDetailed(t: Twin, courseId: string, paper: string, detailed: boolean): Twin {
  const cur = t.detailedPapers[courseId] ?? [];
  const next = detailed ? [...new Set([...cur, paper])] : cur.filter((p) => p !== paper);
  return { ...t, detailedPapers: { ...t.detailedPapers, [courseId]: next }, updatedAt: new Date().toISOString() };
}

export interface LevelEstimate {
  level: Level;
  why: string;
  source: Source | "estimate";
  /** Source tag for the Your Twin page. */
  tag: SourceTag;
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
    return { level: st.level, why: src === "you" ? "You set this level." : "Learned from a chat session (you accepted it).", source: src, tag: sourceTag(t, `topics.${key}.level`) };
  }
  const tc = twinCourse(t, courseId);
  const asked = t.doubts.log.filter((d) => d.courseId === courseId && same(d.topic, topic)).length;
  const c = st?.checks;
  const est = (level: Level, why: string, tag: SourceTag): LevelEstimate => ({ level, why, source: "estimate", tag });
  const fromList = (list: "weakTopics" | "strongTopics", level: Level, mine: string, chat: string) => {
    const item = tc?.[list].find((x) => same(x, topic)) ?? topic;
    const path = `academics.courses.${courseId}.${list}.${item}`;
    const src = t.sources[path];
    const listEdited = !!t.edited[`academics.courses.${courseId}.${list}`];
    const tag: SourceTag = listEdited ? "set by you" : src === "chat" ? "inferred from chat" : src === "inferred" ? "inferred" : "you told us";
    return est(level, src === "chat" ? chat : (t.reasons[path] ?? mine), tag);
  };
  if (tc && hasTopic(tc.weakTopics, topic)) return fromList("weakTopics", "beginner", "You marked it as a weak topic.", "A chat session showed it's a weak spot (you accepted).");
  if (asked >= RECURRING_AT) return est("beginner", `You've asked about it ${asked} times.`, "learned from usage");
  if (c && c.not_yet >= 2 && c.not_yet > c.understood) return est("beginner", `${c.not_yet} check questions on it haven't landed yet.`, "learned from usage");
  if (tc && hasTopic(tc.strongTopics, topic)) return fromList("strongTopics", "advanced", "You marked it as a strong topic.", "A chat session showed you've got it (you accepted).");
  if (c && c.understood >= 3 && c.not_yet === 0) return est("advanced", `You got ${c.understood} check questions on it right.`, "learned from usage");
  // A course grade alone never says "advanced" on a specific topic: that
  // needs topic evidence (strong topic, passed checks, or the student's word).
  const p = coursePercent(tc);
  if (p != null) return est(p < 55 ? "beginner" : "intermediate", `From your grades in this course so far (${p}%).`, "you told us");
  return est("intermediate", "No signal yet: starting in the middle.", "default");
}

/** A check question was judged: count it on the topic and on the approach used. */
export function recordCheck(t: Twin, courseId: string, topic: string, verdict: CheckVerdict, approach: ExplanationStyle | null): Twin {
  const key = topicKey(courseId, topic);
  const prev = t.topics[key] ?? { level: null, checks: NO_CHECKS };
  const topics = { ...t.topics, [key]: { ...prev, checks: { ...prev.checks, [verdict]: prev.checks[verdict] + 1 } } };
  const approaches = { worked: { ...t.approaches.worked }, failed: { ...t.approaches.failed } };
  let next: Twin = t;
  if (approach && verdict !== "partly") {
    const k = verdict === "understood" ? "worked" : "failed";
    approaches[k][approach] = (approaches[k][approach] ?? 0) + 1;
    // The subject's own counts (what its explanations are tuned by); the global ones are the all-subject total.
    next = withProfile(t, courseId, (pr) => ({ ...pr, approaches: { ...pr.approaches, [k]: { ...pr.approaches[k], [approach]: (pr.approaches[k][approach] ?? 0) + 1 } } }));
  }
  return { ...next, topics, approaches, sources: { ...t.sources, approaches: "usage", [profilePath(courseId, "approaches")]: "usage" }, updatedAt: new Date().toISOString() };
}

function verdictsOf(c: ApproachCounts, pins: Partial<Record<ExplanationStyle, "worked" | "failed">>): Map<ExplanationStyle, "worked" | "failed"> {
  const all = [...new Set([...Object.keys(c.worked), ...Object.keys(c.failed), ...Object.keys(pins)])] as ExplanationStyle[];
  const out = new Map<ExplanationStyle, "worked" | "failed">();
  for (const a of all) {
    const w = c.worked[a] ?? 0;
    const f = c.failed[a] ?? 0;
    const v = pins[a] ?? (w > f ? "worked" : f > w ? "failed" : null);
    if (v) out.set(a, v);
  }
  return out;
}

/**
 * Approaches that landed more often than they failed, and vice versa. Without a courseId: all subjects' chats
 * combined + the student's pins. With a courseId: the subject's own verdict per approach first (its chats +
 * pins); the fallback is only what the student pinned globally, never another subject's chat results.
 */
export function approachSummary(t: Twin, courseId?: string): { worked: ExplanationStyle[]; failed: ExplanationStyle[]; fromSubject: ExplanationStyle[] } {
  const global = verdictsOf(courseId ? { worked: {}, failed: {} } : t.approaches, t.approachPins ?? {});
  const pr = courseId ? subjectProfile(t, courseId) : null;
  const sub = pr ? verdictsOf(pr.approaches, pr.approachPins) : new Map<ExplanationStyle, "worked" | "failed">();
  const merged = new Map([...global, ...sub]);
  const all = [...merged.keys()];
  return {
    worked: all.filter((a) => merged.get(a) === "worked"),
    failed: all.filter((a) => merged.get(a) === "failed"),
    fromSubject: [...sub.keys()],
  };
}

/**
 * Structured twin slice for the doubt chat. The server renders only the lines
 * that matter once retrieval knows the topic (ai/chat.ts), so the prompt
 * carries just the retrieved topics' levels.
 */
export interface DoubtSlice {
  /** Overall strength in this subject (sets the default pitch). */
  strength: Strength;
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
  // Subject profile first, global defaults where the subject has nothing.
  const L = effectiveLearning(t, courseId);
  const a = approachSummary(t, courseId);
  return {
    strength: subjectStrength(t, courseId).level,
    styles: L.styles,
    depth: L.depth,
    mathComfort: L.mathComfort,
    prefersCode: L.prefersCode,
    language: L.language,
    phrasing: L.phrasing,
    weak: weakTopics(t, courseId),
    strong: twinCourse(t, courseId)?.strongTopics ?? [],
    levels,
    worked: a.worked,
    failed: a.failed,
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
      if (t.edited[`academics.courses.${p.courseId}.weakTopics`] || t.edited[`academics.courses.${p.courseId}.strongTopics`]) return "you edited these lists";
      return said && tc && hasTopic(tc.strongTopics, p.topic) ? "you listed it as strong" : null;
    case "strong_topic":
      if (!p.topic) return "invalid";
      if (tc && hasTopic(tc.strongTopics, p.topic)) return "already strong";
      if (t.edited[`academics.courses.${p.courseId}.weakTopics`] || t.edited[`academics.courses.${p.courseId}.strongTopics`]) return "you edited these lists";
      return said && tc && hasTopic(tc.weakTopics, p.topic) ? "you listed it as weak" : null;
    case "recurring_confusion":
      if (!p.topic) return "invalid";
      if (t.sources[profilePath(p.courseId, "recurringConfusions")] === "you") return "you edited this list";
      return hasTopic(subjectProfile(t, p.courseId).recurringConfusions, p.topic) ? "already recorded" : null;
    case "approach_worked":
    case "approach_failed":
      if (!(STYLES as readonly string[]).includes(p.value)) return "invalid";
      return subjectProfile(t, p.courseId).approachPins[p.value as ExplanationStyle] ? "you set this for this subject" : null;
    case "doubt_phrasing":
      if (!["vague", "precise", "conceptual", "procedural"].includes(p.value)) return "invalid";
      if (t.sources[profilePath(p.courseId, "phrasing")] === "you") return "you set this";
      return effectiveLearning(t, p.courseId).phrasing === p.value ? "no change" : null;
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
    const base: TwinCourse = cur ?? blankCourse(p.courseId);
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
    // The fields below only ever change THIS subject's profile (never the global defaults).
    case "recurring_confusion":
      next = withProfile(next, p.courseId, (pr) => ({ ...pr, recurringConfusions: [...pr.recurringConfusions, topic] }));
      sources[profilePath(p.courseId, `recurringConfusions.${topic}`)] = "chat";
      break;
    case "approach_worked":
    case "approach_failed": {
      const k = p.field === "approach_worked" ? "worked" : "failed";
      const a = p.value as ExplanationStyle;
      next = withProfile(next, p.courseId, (pr) => ({ ...pr, approaches: { ...pr.approaches, [k]: { ...pr.approaches[k], [a]: (pr.approaches[k][a] ?? 0) + 2 } } }));
      sources[profilePath(p.courseId, `approaches.${k}.${a}`)] = "chat";
      break;
    }
    case "doubt_phrasing":
      next = withProfile(next, p.courseId, (pr) => ({ ...pr, phrasing: p.value as Phrasing }));
      sources[profilePath(p.courseId, "phrasing")] = "chat";
      break;
  }
  const history = [...t.history, { ...p, outcome: "accepted" as const, decidedAt: new Date().toISOString() }].slice(-HISTORY_MAX);
  return { ...next, history, sources, updatedAt: new Date().toISOString() };
}

const HISTORY_MAX = 60;

/** Twin slice for the Curator: only the fields it may propose, for the topics discussed, plus what's locked. */
export function curatorContext(t: Twin, courseId: string, topics: string[]): { twin: string; locked: string[] } {
  const tc = twinCourse(t, courseId);
  const lines = topics.map((x) => `${x}: ${topicLevel(t, courseId, x).level}`);
  const out = [`Levels: ${lines.join("; ") || "none yet"}.`];
  if (tc?.weakTopics.length) out.push(`Weak: ${tc.weakTopics.join("; ")}.`);
  if (tc?.strongTopics.length) out.push(`Strong: ${tc.strongTopics.join("; ")}.`);
  // Only THIS subject's profile (subject values, global defaults where it has none).
  const pr = subjectProfile(t, courseId);
  const L = effectiveLearning(t, courseId);
  out.unshift(`Subject strength: ${subjectStrength(t, courseId).level}.`);
  if (pr.recurringConfusions.length) out.push(`Recurring confusions in this subject: ${pr.recurringConfusions.join("; ")}.`);
  const a = approachSummary(t, courseId);
  out.push(`Preferred styles here: ${L.styles.join(", ")}. Worked: ${a.worked.join(", ") || "-"}. Failed: ${a.failed.join(", ") || "-"}.`);
  if (L.phrasing) out.push(`Doubt phrasing: ${L.phrasing}.`);
  const locked: string[] = [];
  for (const x of topics) if (t.sources[`topics.${topicKey(courseId, x)}.level`] === "you") locked.push(`level of ${x}`);
  if (t.sources["academics.courses"] === "you") locked.push("removing the student's own weak/strong topics");
  if (t.sources[profilePath(courseId, "phrasing")] === "you") locked.push("doubt_phrasing");
  return { twin: out.join("\n"), locked };
}

/** Plain-English line for a Curator proposal (cards on the course page, timeline on Your Twin). */
export function describeProposal(p: Pick<TwinProposal, "field" | "topic" | "value">): string {
  switch (p.field) {
    case "topic_level":
      return `You're at ${p.value} level on ${p.topic}.`;
    case "weak_topic":
      return `${p.topic} is a weak spot for you.`;
    case "strong_topic":
      return `You've got a good handle on ${p.topic}.`;
    case "recurring_confusion":
      return `${p.topic} keeps tripping you up.`;
    case "approach_worked":
      return `${STYLE_LABEL[p.value as ExplanationStyle] ?? p.value} work well for you.`;
    case "approach_failed":
      return `${STYLE_LABEL[p.value as ExplanationStyle] ?? p.value} don't land for you.`;
    case "doubt_phrasing":
      return `Your questions tend to be ${p.value}.`;
  }
}

export function rejectProposal(t: Twin, id: string): Twin {
  const p = t.pending.find((x) => x.id === id);
  const history = p ? [...t.history, { ...p, outcome: "rejected" as const, decidedAt: new Date().toISOString() }].slice(-HISTORY_MAX) : t.history;
  return { ...t, history, pending: t.pending.filter((x) => x.id !== id) };
}

// ---------------- student edits (Your Twin page) ----------------

const stamp = (t: Twin, path: string): Pick<Twin, "sources" | "edited" | "updatedAt"> => ({
  sources: { ...t.sources, [path]: "you" },
  edited: { ...t.edited, [path]: new Date().toISOString() },
  updatedAt: new Date().toISOString(),
});

type Sections = Pick<Twin, "behaviour" | "learning" | "goals" | "context" | "academics">;

/** The student edits a top-level trait, e.g. ("behaviour", "sessionLengthMin", 45). Marked "set by you"; never overwritten. */
export function editTrait<S extends keyof Sections, K extends keyof Sections[S] & string>(t: Twin, section: S, key: K, value: Sections[S][K]): Twin {
  return { ...t, [section]: { ...t[section], [key]: value }, ...stamp(t, `${section}.${key}`) };
}

export function editPhrasing(t: Twin, phrasing: Twin["doubts"]["phrasing"]): Twin {
  return { ...t, doubts: { ...t.doubts, phrasing }, ...stamp(t, "doubts.phrasing") };
}

export function editRecurring(t: Twin, list: string[]): Twin {
  return { ...t, doubts: { ...t.doubts, recurringConfusions: list }, ...stamp(t, "doubts.recurringConfusions") };
}

export function blankCourse(courseId: string): TwinCourse {
  return { courseId, profile: blankProfile(), grades: [], targetGrade: null, confidence: null, weakTopics: [], strongTopics: [], notes: "" };
}

export type ProfileEditable = "strength" | "styles" | "depth" | "mathComfort" | "phrasing" | "recurringConfusions";

/** The student edits (or, with null, resets to the default) one field of a subject profile. */
export function editSubjectProfile<K extends ProfileEditable>(t: Twin, courseId: string, key: K, value: SubjectProfile[K] | null): Twin {
  const empty = key === "recurringConfusions" ? [] : null;
  const next = withProfile(t, courseId, (pr) => ({ ...pr, [key]: value ?? empty }));
  const path = profilePath(courseId, key);
  if (value !== null) return { ...next, ...stamp(t, path) };
  const sources = { ...t.sources };
  const edited = { ...t.edited };
  delete sources[path];
  delete edited[path];
  return { ...next, sources, edited, updatedAt: new Date().toISOString() };
}

/** "Works for me / doesn't" for one approach in one subject (null = back to what the chats show). */
export function editSubjectApproach(t: Twin, courseId: string, style: ExplanationStyle, verdict: "worked" | "failed" | null): Twin {
  const next = withProfile(t, courseId, (pr) => {
    const approachPins = { ...pr.approachPins };
    if (verdict) approachPins[style] = verdict;
    else delete approachPins[style];
    return { ...pr, approachPins };
  });
  return { ...next, ...stamp(t, profilePath(courseId, `approaches.${style}`)) };
}

/** The student edits one field of a course (grades, target, weak/strong topics…). */
export function editCourse<K extends keyof TwinCourse & string>(t: Twin, courseId: string, key: K, value: TwinCourse[K]): Twin {
  const cur = twinCourse(t, courseId);
  const courses = cur ? t.academics.courses.map((c) => (c.courseId === courseId ? { ...c, [key]: value } : c)) : [...t.academics.courses, { ...blankCourse(courseId), [key]: value }];
  return { ...t, academics: { ...t.academics, courses }, ...stamp(t, `academics.courses.${courseId}.${key}`) };
}

/** Set (or, with null, clear back to the estimate) the level of one topic. */
export function editTopicLevel(t: Twin, courseId: string, topic: string, level: Level | null): Twin {
  const key = topicKey(courseId, topic);
  const prev = t.topics[key] ?? { level: null, checks: NO_CHECKS };
  const next: Twin = { ...t, topics: { ...t.topics, [key]: { ...prev, level } } };
  if (level) return { ...next, ...stamp(t, `topics.${key}.level`) };
  const sources = { ...t.sources };
  const edited = { ...t.edited };
  delete sources[`topics.${key}.level`];
  delete edited[`topics.${key}.level`];
  return { ...next, sources, edited, updatedAt: new Date().toISOString() };
}

/** The student says an approach works / doesn't work for them (null = go back to what the chats show). */
export function editApproach(t: Twin, style: ExplanationStyle, verdict: "worked" | "failed" | null): Twin {
  const approachPins = { ...t.approachPins };
  if (verdict) approachPins[style] = verdict;
  else delete approachPins[style];
  return { ...t, approachPins, ...stamp(t, `approaches.${style}`) };
}

/** What the Your Twin page shows as the source tag of a field. */
export type SourceTag = "set by you" | "you told us" | "inferred" | "inferred from chat" | "learned from usage" | "default";
export function sourceTag(t: Twin, path: string): SourceTag {
  if (t.edited[path]) return "set by you";
  const s = t.sources[path];
  return s === "you" ? "you told us" : s === "inferred" ? "inferred" : s === "chat" ? "inferred from chat" : s === "usage" ? "learned from usage" : "default";
}

/** Compact profile for the one-sentence AI summary (~80-120 tokens). */
export function summaryContext(s: Pick<AppState, "twin" | "courses">): string {
  const t = s.twin;
  if (!t) return "";
  const b = t.behaviour;
  const a = approachSummary(t);
  const name = (id: string) => s.courses.find((c) => c.id === id)?.short ?? id;
  const lines = [
    `Work habits: ${b.eveOfDeadline ? "works on the eve of deadlines" : b.procrastination >= 0.5 ? "tends to start late" : "starts early"}; ${pct(b.procrastination)} of submission work in the last 3 days; tasks take ${b.estimateFactor}x estimates; sticks to plan ${pct(b.adherence)}.`,
    `Learns via: ${(a.worked.length ? a.worked : t.learning.styles).join(", ")}${a.failed.length ? `; not via ${a.failed.join(", ")}` : ""}.`,
  ];
  for (const c of t.academics.courses) {
    const L = effectiveLearning(t, c.courseId);
    const bits = [
      `${subjectStrength(t, c.courseId).level} overall${L.fromSubject.includes("styles") ? `, prefers ${L.styles.join(" + ")}${L.fromSubject.includes("depth") ? `, ${L.depth} answers` : ""}` : ""}`,
      c.strongTopics.length ? `strong in ${c.strongTopics.join(", ")}` : "",
      c.weakTopics.length ? `struggling with ${c.weakTopics.join(", ")}` : "",
    ].filter(Boolean);
    if (bits.length) lines.push(`${name(c.courseId)}: ${bits.join("; ")}.`);
  }
  if (t.academics.cgpa != null) lines.push(`CGPA ${t.academics.cgpa}${t.academics.targetCgpa ? `, aiming for ${t.academics.targetCgpa}` : ""}.`);
  return lines.join("\n");
}

/** Summary sentence without the AI (before the first one is generated, or if it fails). */
export function fallbackSummary(t: Twin): string {
  const b = t.behaviour;
  const a = approachSummary(t);
  const habit = b.eveOfDeadline ? "Eve-of-deadline worker" : b.procrastination >= 0.5 ? "Late starter" : "Early starter";
  const best = a.worked[0] ?? t.learning.styles[0];
  const via = best ? `, learns best through ${STYLE_LABEL[best]}` : "";
  const strong = t.academics.courses.flatMap((c) => c.strongTopics)[0];
  const weak = t.academics.courses.flatMap((c) => c.weakTopics)[0];
  return `${habit}${via}${strong ? `, strong in ${strong}` : ""}${weak ? `, struggling with ${weak}` : ""}.`;
}

// ---------------- getTwinContext(purpose) ----------------

export type TwinPurpose = "doubt" | "roadmap" | "predictor" | "steps" | "proof";

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The ONLY way twin data reaches an LLM prompt: a short text slice with just
 * the fields `purpose` needs. Kept small (~60-150 tokens) for Groq's free tier.
 * With a courseId the SUBJECT profile comes first (strength, style, approaches,
 * confusions of that subject), falling back to the global defaults.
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
      // Subject profile first; global defaults only where the subject has nothing.
      const L = effectiveLearning(t, courseId);
      const a = approachSummary(t, courseId);
      if (courseId) lines.push(`${name(courseId)}: ${subjectStrength(t, courseId).level} overall.`);
      lines.push(`Explain using: ${L.styles.join(", ")}. Length: ${L.depth}.`);
      lines.push(`Math comfort ${L.mathComfort}/5${L.prefersCode ? "; likes code snippets" : ""}. Language: ${L.language}.`);
      if (a.worked.length || a.failed.length) lines.push(`Worked before: ${a.worked.join(", ") || "-"}; failed: ${a.failed.join(", ") || "-"}.`);
      if (weak.length) lines.push(`Known weak topics: ${weak.join("; ")}.`);
      if (courseId && subjectProfile(t, courseId).recurringConfusions.length) lines.push(`Keeps coming back to: ${subjectProfile(t, courseId).recurringConfusions.join("; ")}.`);
      if (tc?.strongTopics.length) lines.push(`Comfortable with: ${tc.strongTopics.join("; ")} (good anchors for analogies).`);
      if (L.phrasing) lines.push(`Their questions tend to be ${L.phrasing}.`);
      break;
    }
    case "predictor": {
      if (courseId) lines.push(`${name(courseId)}: ${subjectStrength(t, courseId).level} overall.`);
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

/**
 * Twin for the seeded demo student (week ~11). Behaviour is then learned from the seed history.
 * Subjects deliberately differ, so the per-subject twin is visible:
 *   OS   strong at the concepts (bombed the midsem on time), prefers short formal answers; formal landed in chat.
 *   LLM  weak-to-intermediate, prefers analogies + examples, maths comfort 2; notes coverage measured from the material.
 *   PPL / TOC  no chat data yet: blank profile, strength from grades only (+ the weak/strong topics the student named).
 * The global defaults are what the student said overall; the global approach counts are the all-subject totals.
 */
export function demoTwin(today: ISODate): Twin {
  const t = emptyTwin(today);
  const os = "academics.courses.os.profile";
  const llm = "academics.courses.llm.profile";
  return {
    ...t,
    context: {
      weekOfSemester: 11,
      onboardedOn: today,
      situation:
        "Week 11. OS concepts click for me and I like short, formal answers there, but I bombed the OS midsem (14/30) on time: synchronization and deadlocks went badly. PPL midsem was okay. Haven't really started the PPL interpreter. TOC pumping lemma still confuses me. In the LLM course I'm still finding my feet: embeddings clicked but quantization and RAG evaluation lost me, analogies help. I usually do assignments the night before. Want to get my CGPA from 7.4 to 8.",
    },
    academics: {
      cgpa: 7.4,
      targetCgpa: 8.0,
      courses: [
        {
          courseId: "os",
          profile: { ...blankProfile(), strength: "strong", styles: ["formal", "step-by-step"], depth: "short", mathComfort: 4, approaches: { worked: { formal: 3, "step-by-step": 1 }, failed: { analogy: 1 } } },
          grades: [{ component: "Quiz 1", score: 3, outOf: 5 }, { component: "Assignment 1", score: 6.5, outOf: 8 }, { component: "Midsem", score: 14, outOf: 30 }, { component: "Lab evaluation", score: 4, outOf: 5 }],
          targetGrade: "B",
          confidence: 2,
          weakTopics: ["Synchronization", "Deadlocks"],
          strongTopics: ["Processes and threads"],
          notes: "Bombed the midsem on time, not on understanding.",
        },
        { courseId: "ppl", profile: blankProfile(), grades: [{ component: "Assignment 1", score: 5, outOf: 6 }, { component: "Quiz 1", score: 5, outOf: 7 }, { component: "Midsem", score: 19, outOf: 30 }], targetGrade: "A-", confidence: 3, weakTopics: ["Type systems and type inference"], strongTopics: ["Functional programming in Racket"], notes: "" },
        { courseId: "toc", profile: blankProfile(), grades: [{ component: "Tutorial test 1", score: 3.5, outOf: 5 }, { component: "Midsem", score: 21, outOf: 30 }, { component: "Tutorial test 2", score: 3, outOf: 5 }], targetGrade: "B", confidence: 3, weakTopics: ["Regular expressions and the pumping lemma"], strongTopics: ["DFA and NFA"], notes: "" },
        {
          courseId: "llm",
          profile: { ...blankProfile(), strength: "weak-to-intermediate", styles: ["analogy", "example"], mathComfort: 2, approaches: { worked: { analogy: 4, example: 2 }, failed: { formal: 3 } } },
          grades: [{ component: "Quiz 1", score: 8, outOf: 10 }],
          targetGrade: "A",
          confidence: 4,
          weakTopics: ["Quantization and Mixed-Precision Training", "Evaluation, Robustness, and Counterfactuals"],
          strongTopics: ["Embeddings and Tokenization"],
          notes: "Favourite course.",
        },
      ],
    },
    // Global defaults: used for any subject that doesn't override them (PPL, TOC).
    learning: { styles: ["example", "step-by-step"], depth: "short", prefersCode: true, mathComfort: 3, language: "English" },
    goals: { primary: "grade-up", hoursPerWeek: 25, constraints: [] },
    // All-subject totals of the chat outcomes (formal: landed in OS, failed in LLMs -> no global verdict).
    approaches: { worked: { analogy: 4, example: 2, formal: 3, "step-by-step": 1 }, failed: { formal: 3, analogy: 1 } },
    topics: { [topicKey("llm", "Embeddings and Tokenization")]: { level: null, checks: { understood: 3, partly: 0, not_yet: 0 } } },
    history: demoHistory(today),
    sources: {
      "academics.cgpa": "you",
      "academics.targetCgpa": "you",
      "academics.courses": "you",
      "context.weekOfSemester": "inferred",
      "learning.styles": "inferred",
      "learning.depth": "you",
      "learning.prefersCode": "inferred",
      "goals.primary": "inferred",
      "goals.hoursPerWeek": "you",
      approaches: "usage",
      [`${os}.strength`]: "you",
      [`${os}.styles`]: "you",
      [`${os}.depth`]: "you",
      [`${os}.mathComfort`]: "inferred",
      [`${os}.approaches.worked.formal`]: "chat",
      [`${os}.approaches`]: "usage",
      [`${llm}.strength`]: "inferred",
      [`${llm}.styles`]: "you",
      [`${llm}.mathComfort`]: "you",
      [`${llm}.approaches.worked.analogy`]: "chat",
      [`${llm}.approaches.failed.formal`]: "chat",
      [`${llm}.approaches`]: "usage",
    } as Record<string, Source>,
    reasons: {
      "context.weekOfSemester": 'You wrote: "Week 11."',
      "goals.primary": 'You wrote: "Want to get my CGPA from 7.4 to 8."',
      "learning.styles": "The starting point for any subject you haven't said more about yet.",
      "learning.prefersCode": "You mentioned the interpreter and RAG pipeline assignments and asked for code in chat.",
      [`${os}.strength`]: 'You wrote: "OS concepts click for me" (the midsem went badly "on time", not on understanding).',
      [`${os}.styles`]: 'You wrote: "I like short, formal answers there."',
      [`${os}.depth`]: 'You wrote: "I like short, formal answers there."',
      [`${os}.mathComfort`]: "Formal definitions landed in 3 of your OS chats.",
      [`${llm}.strength`]: "You wrote: \"In the LLM course I'm still finding my feet.\" (Your 8/10 quiz alone would say strong.)",
      [`${llm}.styles`]: 'You wrote: "analogies help."',
      [`${llm}.mathComfort`]: "You asked for explanations without the maths in an LLM chat.",
      "academics.courses.llm.weakTopics.Quantization and Mixed-Precision Training": 'You wrote: "quantization and RAG evaluation lost me."',
      "academics.courses.llm.weakTopics.Evaluation, Robustness, and Counterfactuals": 'You wrote: "quantization and RAG evaluation lost me."',
      "academics.courses.llm.strongTopics.Embeddings and Tokenization": 'You wrote: "embeddings clicked", and you got 3 check questions on it right.',
      "academics.courses.os.weakTopics.Synchronization": 'You wrote: "synchronization and deadlocks went badly."',
      "academics.courses.os.weakTopics.Deadlocks": 'You wrote: "synchronization and deadlocks went badly."',
      "academics.courses.toc.weakTopics.Regular expressions and the pumping lemma": 'You wrote: "TOC pumping lemma still confuses me."',
    },
  };
}

/** Earlier Twin Curator decisions for the demo student, so the timeline tells a story. */
function demoHistory(today: ISODate): CuratorEvent[] {
  const at = (daysAgo: number, h: number) => new Date(new Date(`${today}T00:00:00`).getTime() - daysAgo * 864e5 + h * 36e5).toISOString();
  const ev = (id: string, daysAgo: number, field: CuratorField, topic: string | null, value: string, evidence: string, outcome: CuratorEvent["outcome"], confidence: number, courseId = "llm"): CuratorEvent => ({
    id: `demo-${id}`,
    courseId,
    field,
    topic,
    value,
    evidence,
    confidence,
    at: at(daysAgo, 22),
    outcome,
    decidedAt: at(daysAgo, 22.2),
  });
  return [
    ev("1", 12, "approach_worked", null, "analogy", "oh okay the library index analogy actually makes it click", "accepted", 0.85),
    ev("2", 12, "doubt_phrasing", null, "vague", "wait what", "rejected", 0.55),
    ev("3", 8, "approach_failed", null, "formal", "too many symbols, can you say it without the maths", "accepted", 0.8),
    ev("3b", 6, "approach_worked", null, "formal", "ok the formal definition with the four conditions is way clearer than the story", "accepted", 0.8, "os"),
    ev("4", 5, "strong_topic", "Embeddings and Tokenization", "Embeddings and Tokenization", "so similar meanings end up close together in the vector space, that's why cosine works", "accepted", 0.75),
    ev("5", 2, "topic_level", "Vector Databases", "advanced", "HNSW is just a skip list but in graph form right", "rejected", 0.6),
  ];
}
