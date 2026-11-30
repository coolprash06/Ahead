// Turns a reviewed handout extraction into courses, assessments and tasks.
// Pure and deterministic (no LLM): the student has already checked every
// value on the review screen.

import { breakdown, estimateHours } from "./breakdown";
import { replan } from "./planner";
import type { HandoutExtraction } from "./ai/handout";
import type { AppState, Assessment, ComponentKind, Course, PlanStep, Task } from "./types";

/** Stored date for TBA items. Planner, risk and crunch skip dateStatus "tba". */
export const TBA_DATE = "9999-12-31";

const PALETTE = ["#8b5cf6", "#ec4899", "#0ea5e9", "#84cc16", "#f97316", "#14b8a6", "#ef4444", "#6366f1"];

export interface DraftComponent {
  name: string;
  kind: ComponentKind;
  weightage: number;
  /** YYYY-MM-DD, or "" when TBA. */
  date: string;
  dateText: string;
  sourceQuote: string;
  brief: string | null;
  include: boolean;
}

export interface HandoutDraft {
  courseCode: string;
  courseTitle: string;
  short: string;
  components: DraftComponent[];
  topics: { name: string; lectures: number }[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function toDraft(x: HandoutExtraction): HandoutDraft {
  return {
    courseCode: x.courseCode.trim(),
    courseTitle: titleCase(x.courseTitle.trim()),
    short: initials(x.courseTitle),
    components: x.components.map((c) => ({
      name: c.name.trim(),
      kind: c.kind,
      weightage: c.weightage,
      date: c.date && DATE_RE.test(c.date) ? c.date : "",
      dateText: c.dateText,
      sourceQuote: c.sourceQuote,
      brief: c.brief,
      // Attendance / participation have no work to plan.
      include: c.kind !== "other",
    })),
    topics: x.topics.filter((t) => t.name.trim()).map((t) => ({ name: t.name.trim(), lectures: Math.max(1, Math.round(t.lectures)) })),
  };
}

export function initials(title: string): string {
  const skip = new Set(["of", "and", "the", "in", "to", "for", "&"]);
  return title
    .split(/\s+/)
    .filter((w) => w && !skip.has(w.toLowerCase()))
    .map((w) => w[0]!.toUpperCase())
    .join("")
    .slice(0, 5);
}

/** "OPERATING SYSTEMS" -> "Operating Systems"; mixed-case titles are left alone. */
function titleCase(t: string): string {
  if (t !== t.toUpperCase()) return t;
  const small = new Set(["of", "and", "the", "in", "to", "for"]);
  return t
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function courseIdFor(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "") || "course";
}

/** Problems the review screen should show before import. */
export function draftWarnings(d: HandoutDraft): string[] {
  const w: string[] = [];
  const total = d.components.reduce((x, c) => x + (Number(c.weightage) || 0), 0);
  if (Math.abs(total - 100) > 0.5) w.push(`Weightages add up to ${round(total)}%, not 100%. Check for a missed or split component.`);
  const tba = d.components.filter((c) => c.include && !c.date);
  if (tba.length) w.push(`${tba.length} date${tba.length > 1 ? "s are" : " is"} TBA: ${tba.map((c) => c.name).join(", ")}. They won't be planned until you add a date.`);
  if (!d.courseCode.trim() || !d.courseTitle.trim()) w.push("Course code or title is missing.");
  return w;
}

/**
 * Deterministic check of one extracted row against its own source quote:
 * the weightage and the day/month must literally appear in the handout line.
 * Catches the LLM's typical slips (date digits read as weightage, wrong row).
 */
export function rowIssues(c: DraftComponent): string[] {
  const out: string[] = [];
  const q = c.sourceQuote;
  const nums = (q.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (c.weightage > 0 && !nums.includes(Number(c.weightage))) out.push(`${c.weightage}% doesn't appear in the handout line`);
  if (c.date) {
    const [, m, d] = c.date.split("-").map(Number);
    const dm = new RegExp(`\\b0?${d}\\s*[/.\\-]\\s*0?${m}\\b`);
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const named = new RegExp(`\\b0?${d}\\s*(st|nd|rd|th)?\\s*${months[m! - 1]}|${months[m! - 1]}\\w*\\s*0?${d}\\b`, "i");
    if (!dm.test(q) && !named.test(q) && !dm.test(c.dateText) && !named.test(c.dateText)) out.push("date not found in the handout line");
  }
  return out;
}

/** Assignment-like components that get AI step breakdowns. */
export function isBuildKind(k: ComponentKind): boolean {
  return k === "assignment" || k === "project";
}

/** Assessment id for component i, so step results can be keyed before import. */
export function assessmentIdFor(d: HandoutDraft, i: number): string {
  return `${courseIdFor(d.courseCode)}-h${i}`;
}

/**
 * Merge a reviewed handout into the state.
 * - mode "fresh": drop the demo data and start the student's own semester.
 * - mode "add": add the course (re-uploading the same course code replaces it).
 */
export function importHandout(s: AppState, d: HandoutDraft, mode: "fresh" | "add", steps: Record<string, PlanStep[]> = {}): AppState {
  const base: AppState =
    mode === "fresh"
      ? { ...s, isDemo: false, profile: { ...s.profile, name: "You" }, courses: [], assessments: [], tasks: [], pastPapers: [], settings: { ...s.settings, extra: {} } }
      : s;

  // Uploading a handout for a course that's already there (same course code)
  // replaces it, keeping its id and colour.
  const existing = base.courses.find((c) => courseIdFor(c.code) === courseIdFor(d.courseCode));
  const cid = existing?.id ?? courseIdFor(d.courseCode);
  const oldIds = new Set(base.assessments.filter((a) => a.courseId === cid).map((a) => a.id));
  const keptCourses = base.courses.filter((c) => c.id !== cid);
  const used = new Set(keptCourses.map((c) => c.color));

  const course: Course = {
    id: cid,
    code: d.courseCode.trim(),
    title: d.courseTitle.trim(),
    short: d.short.trim() || initials(d.courseTitle),
    color: existing?.color ?? PALETTE.find((c) => !used.has(c)) ?? PALETTE[keptCourses.length % PALETTE.length]!,
    source: "handout",
    topics: d.topics.map((t, i) => ({ id: `${cid}-t${i}`, name: t.name, lectures: t.lectures })),
  };

  const assessments: Assessment[] = [];
  const tasks: Task[] = [];
  d.components.forEach((c, i) => {
    if (!c.include || c.kind === "other") return;
    const kind = c.kind;
    const tba = !DATE_RE.test(c.date);
    const a: Assessment = {
      id: assessmentIdFor(d, i),
      courseId: cid,
      name: c.name,
      kind,
      weightage: Number(c.weightage) || 0,
      date: tba ? TBA_DATE : c.date,
      dateStatus: tba ? "tba" : "fixed",
      estHours: estimateHours(kind, Number(c.weightage) || 0),
      topicIds: topicsInScope(course, kind),
      sourceQuote: c.sourceQuote,
      brief: c.brief ?? undefined,
      steps: steps[assessmentIdFor(d, i)],
    };
    assessments.push(a);
    // Work already past its date isn't planned.
    if (!tba && a.date < s.today) return;
    breakdown(a, course).forEach((t, j) => tasks.push({ ...t, id: `${a.id}-t${j}` }));
  });

  return replan({
    ...base,
    courses: [...keptCourses, course],
    assessments: [...base.assessments.filter((a) => !oldIds.has(a.id)), ...assessments],
    tasks: [...base.tasks.filter((t) => !oldIds.has(t.assessmentId)), ...tasks],
  });
}

/**
 * Which syllabus topics an exam covers. Handouts rarely say, so:
 * compre = everything; midsem = the first half of the lectures; quizzes and
 * tutorials get generic revision until the student narrows them down.
 */
function topicsInScope(course: Course, kind: Assessment["kind"]): string[] {
  if (kind === "compre") return course.topics.map((t) => t.id);
  if (kind === "midsem") {
    const total = course.topics.reduce((x, t) => x + t.lectures, 0);
    let acc = 0;
    return course.topics.filter((t) => (acc += t.lectures) - t.lectures < total / 2).map((t) => t.id);
  }
  return [];
}

function round(x: number) {
  return Math.round(x * 10) / 10;
}
