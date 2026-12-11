// Shapes shared by the agent graph (server), the agent screen (client) and the evals. No server code here.

import type { Citation } from "../ai/chat";
import type { Depth } from "../twin";

export type Agent = "planner" | "class_analyst" | "resource_analyst" | "matcher" | "tutor" | "verifier" | "web_validator";

/** Read-only work that happens before there is a lesson to approve. */
export const PREP_KINDS = ["class", "resources", "match"] as const;
export type PrepKind = (typeof PREP_KINDS)[number];
export type TaskKind = PrepKind | "teach" | "export" | "check" | "web_check";
/** Who carries out each kind of task. (The Verifier also checks every draft of the Tutor, inside the teach task.) */
export const AGENT_OF: Record<TaskKind, Agent> = { class: "class_analyst", resources: "resource_analyst", match: "matcher", teach: "tutor", export: "tutor", check: "verifier", web_check: "web_validator" };

export type TaskStatus = "pending" | "running" | "done" | "failed" | "skipped";
export interface Task {
  id: string;
  title: string;
  kind: TaskKind;
  /** What exactly to do, for the agent that gets it. check / web_check: the claim or question itself. */
  brief: string;
  /** teach: ids of the topics in the topic map it covers. */
  topics: string[];
  dependsOn: string[];
  status: TaskStatus;
  attempts: number;
  /** One line on how it ended, or why it failed or was skipped. */
  note: string | null;
  /** A failure the Planner has already dealt with: it no longer blocks the tasks after it. */
  handled?: boolean;
}
export interface Plan {
  /** 0 = only preparation and checks so far: nothing the student had to approve. */
  version: number;
  goal: string;
  /** Why this version exists. */
  reason: string;
  tasks: Task[];
}
export interface PlanDiff {
  kept: string[];
  added: string[];
  removed: string[];
}

export interface Goal {
  summary: string;
  topic: string | null;
  depth: Depth | null;
}

export type Origin = "lecture" | "notes" | "textbook" | "slides" | "paper" | "web";
/** One retrieved passage. `n` is its citation number for the whole session. */
export interface Evidence extends Citation {
  /** Chunk id or address: the same passage found twice keeps its number. */
  id: string;
  origin: Origin;
  text: string;
  /** Web results only. */
  url: string | null;
}

/** Two sources that contradict each other, and which one the student wants to follow. */
export const CHOICES = ["a", "b", "both", "web"] as const;
export type Choice = (typeof CHOICES)[number];
export interface Conflict {
  id: string;
  topic: string;
  a: number;
  aClaim: string;
  b: number;
  bClaim: string;
  choice: Choice | null;
}

/** What the Class Material Analyst hands on. */
export interface ClassReport {
  topics: { title: string; summary: string; evidence: number[] }[];
  /** Words the speech recognition got wrong. `heard` is checked to be in the transcript. */
  corrections: { n: number; heard: string; meant: string }[];
  /** In the lecture, but not in the student's notes. */
  gaps: { point: string; n: number }[];
  /** Checkable facts in the notes, for the Matcher to compare with the textbook. */
  noteClaims: { claim: string; n: number }[];
}
/** What the Resource Analyst hands on. */
export interface ResourceReport {
  topics: { title: string; summary: string; evidence: number[] }[];
  missing: string | null;
}
/** The Matcher's result: what the lesson can be built from. */
export const COVERAGE = ["covered", "partly", "missing"] as const;
export interface MapTopic {
  id: string;
  title: string;
  summary: string;
  evidence: number[];
  /** How well the student's own notes cover it. Null = the notes weren't looked at. */
  inNotes: (typeof COVERAGE)[number] | null;
  gap: string | null;
}

/** A sentence the Verifier kept out of the lesson. */
export interface Removed {
  text: string;
  verdict: "unsupported" | "contradicted";
  why: string;
}
export const CHECK_VERDICTS = ["supported", "contradicted", "not_confirmed"] as const;
/** The outcome of checking one claim. */
export interface ClaimCheck {
  claim: string;
  verdict: (typeof CHECK_VERDICTS)[number];
  /** The corrected or confirmed statement, with citations. */
  statement: string;
  citations: number[];
  by: "verifier" | "web_validator";
}

export const EXPORT_FORMATS = ["pdf", "markdown", "both"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export interface ExportFile {
  id: string;
  name: string;
  bytes: number;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

/** Everything the student sees in the middle column, in order. */
export type FeedItem = { id: string } & (
  | { kind: "student"; text: string }
  | { kind: "note"; agent: Agent; text: string }
  | { kind: "class"; report: ClassReport }
  | { kind: "map"; topics: MapTopic[]; conflicts: Conflict[] }
  /** `checked` = statements the Verifier confirmed. */
  | { kind: "section"; title: string; markdown: string; citations: number[]; conflicts: Conflict[]; checked: number; removed: Removed[] }
  | { kind: "check"; check: ClaimCheck }
  | { kind: "export"; files: ExportFile[] }
);
/** Omit that keeps the union's members apart. */
export type NewFeedItem = FeedItem extends infer T ? (T extends { id: string } ? Omit<T, "id"> : never) : never;

export interface TraceEvent {
  id: string;
  at: string;
  who: Agent | "tool" | "student";
  type: "decision" | "tool_call" | "tool_result" | "tool_error" | "plan" | "approval";
  text: string;
  tool?: string;
  args?: unknown;
  taskId?: string | null;
  model?: string;
  /** Used by this model call, prompt and answer. */
  tokens?: number;
  ms?: number;
}

/** Where the graph is waiting for the student. */
export type Pause =
  | { kind: "clarify"; question: string; options: string[] }
  | { kind: "plan"; plan: Plan; diff: PlanDiff | null }
  | { kind: "conflict"; conflicts: Conflict[] }
  | { kind: "web"; claim: string; query: string; tool: string; results: WebResult[] }
  | { kind: "export"; title: string; format: ExportFormat }
  | { kind: "proceed"; next: string };

/** The student's answer to a pause. `message` = they typed something instead of using the buttons. */
export type Reply =
  | { action: "approve" }
  | {
      action: "edit";
      /** Feedback in their own words. */
      text?: string;
      /** plan: task ids to drop. */
      removeTasks?: string[];
      /** web: indexes of the results that may be used. */
      keep?: number[];
      /** export */
      title?: string;
      format?: ExportFormat;
    }
  | { action: "reject"; text?: string }
  /** conflict: conflict id -> which source to follow. */
  | { action: "choose"; choices: Record<string, Choice> }
  | { action: "message"; text: string };

/** What the client gets after every turn. */
export interface AgentView {
  threadId: string;
  goal: Goal | null;
  plan: Plan | null;
  feed: FeedItem[];
  trace: TraceEvent[];
  evidence: Evidence[];
  pause: Pause | null;
  /** The last run stopped on an error and can be continued. */
  interrupted: boolean;
}
