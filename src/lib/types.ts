// Core data model. Everything the app knows about the student lives in one
// AppState object, stored in the browser (localStorage). Only the slice of the
// AI Twin a feature needs (getTwinContext in twin.ts) is sent to the LLM.
//
// Workload is measured in HOURS throughout (suggestion 1): assessments carry
// an estimate, tasks are hour-sized chunks of it, and each weekday has an
// available-hours budget. Crunch, risk and the planner all read the same numbers.

import type { ISODate } from "./dates";
import type { Twin } from "./twin";

export type AssessmentKind =
  | "assignment"
  | "project"
  | "lab"
  | "quiz"
  | "tutorial"
  | "midsem"
  | "compre";

/** What handout extraction can return: assessment kinds plus "other" (attendance, participation). */
export const COMPONENT_KINDS = ["assignment", "project", "lab", "quiz", "tutorial", "midsem", "compre", "other"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** Kinds that are sat on a date (revision work) vs. built and submitted. */
export const EXAM_KINDS: AssessmentKind[] = ["quiz", "tutorial", "midsem", "compre"];

export interface Topic {
  id: string;
  name: string;
  /** Number of lectures spent on it: the syllabus-coverage signal for the exam predictor. */
  lectures: number;
}

export interface Course {
  id: string;
  code: string; // e.g. "CS F372"
  title: string; // e.g. "Operating Systems"
  /** Short label for chips, e.g. "OS". Falls back to initials. */
  short?: string;
  color: string; // hex, used for chips/heatmap
  topics: Topic[];
  /** Where the course came from: seeded demo data or a parsed handout. */
  source: "seed" | "handout";
}

export interface Assessment {
  id: string;
  courseId: string;
  name: string; // "Assignment 2: Scheduler simulator"
  kind: AssessmentKind;
  /** Percent of the final course grade (from the handout's evaluation scheme). */
  weightage: number;
  /** Due date / exam date. */
  date: ISODate;
  /** "tba" when the handout says "to be announced": shown, flagged, never guessed. */
  dateStatus: "fixed" | "tba";
  /** Planned effort in hours, before the personal correction factor. */
  estHours: number;
  /** Topic ids in scope (exams/quizzes); empty for assignments. */
  topicIds: string[];
  /** The handout line this was extracted from, shown on the review screen. */
  sourceQuote?: string;
  /** One-line description of the work (from the handout or the student). */
  brief?: string;
  /** AI-generated, assignment-specific steps; share = % of total effort. */
  steps?: PlanStep[];
}

export interface PlanStep {
  title: string;
  share: number;
}

export type TaskStatus = "todo" | "done";

export interface Task {
  id: string;
  assessmentId: string;
  title: string;
  /** Estimated hours for this chunk (raw, before the personal factor). */
  estHours: number;
  /** Day it is currently scheduled for; null = not yet placed by the planner. */
  plannedDate: ISODate | null;
  /** Day it was first scheduled for (used to measure slippage). */
  firstPlannedDate: ISODate | null;
  status: TaskStatus;
  doneDate?: ISODate;
  /** Hours it actually took (feeds the personal estimate-correction factor). */
  actualHours?: number;
  /** How many times this task has been pushed to a later day. */
  deferCount: number;
  /** For revision tasks: the topic this chunk covers. */
  topicId?: string;
  /** Order within its assessment (assignment steps must be done in sequence). */
  seq: number;
  /** Set when the student taps "Not today": the planner won't place it before this day. */
  notBefore?: ISODate;
  /** Local hour (0-23) it was ticked off in the app: feeds the twin's preferred study time. */
  doneHour?: number;
}

export interface Settings {
  /** Available study hours per weekday, indexed 0 = Sunday … 6 = Saturday. */
  capacity: number[];
  /** Days the student can't study at all (sick, travel, fest). */
  unavailable: ISODate[];
  /** Extra hours committed on specific days (set by "Apply recovery plan"). */
  extra?: Record<ISODate, number>;
}

export interface StudentProfile {
  name: string;
  program: string;
  year: number;
}

/** A past paper the student uploaded in the app (exam predictor). Question text stays in the browser. */
export interface PastPaper {
  id: string;
  courseId: string;
  exam: import("./predict/score").ExamMeta;
  questions: (import("./predict/score").QuestionRef & { text: string })[];
  fileName: string;
  addedOn: ISODate;
}

export interface AppState {
  version: 1;
  /** True while this is the seeded demo student (lets us re-seed on a new day). */
  isDemo: boolean;
  /** Real calendar date the state was created on. */
  createdOn: ISODate;
  /** The app's notion of "today". Normally the real date; the demo can advance it. */
  today: ISODate;
  profile: StudentProfile;
  courses: Course[];
  assessments: Assessment[];
  tasks: Task[];
  pastPapers: PastPaper[];
  settings: Settings;
  /** The student model (twin.ts). Optional so older saved states still load. */
  twin?: Twin;
}
