// The Intro to LLMs course material: where it lives, the topic map derived from
// it at ingest (generated/intro-to-llms.json, written by `npm run ingest`), and
// the shape of the resource manifest (read and written by manifest.ts, server only).
// Safe to import on the client: no material text lives here.

import type { ChapterId } from "../course";
import meta from "./generated/intro-to-llms.json";

export interface MaterialTopic {
  id: string;
  name: string;
  summary: string;
  /** Lectures (transcripts) that cover it. */
  lectures: number[];
  /** Source keys that cover it (transcripts "L1", slides "S-…", tutorials "T-…", notes "N-…", papers "P-…"; never textbooks). */
  sources: string[];
  /** Topic ids this one builds on (the lite knowledge graph). */
  prerequisites: string[];
  /** Course-material chunks tagged with it (transcripts, slides, notes, figures; not papers): a rough "time spent" signal. */
  chunkCount: number;
}

export type SourceKind = "transcript" | "slides" | "tutorial" | "notes" | "textbook" | "paper";

/** course = given in class or listed in the handout; other = extra reading. */
export const PAPER_TYPES = ["course", "other"] as const;
export type PaperType = (typeof PAPER_TYPES)[number];

/** PDF pages, both ends included. */
export type PageRange = [number, number];

export interface Source {
  /** "L1", "S-week01-llm-introduction", "T-tutorial-3", "N-intro-to-llm-s-week-2", "B-ai-engineering-rag", "P-attention-is-all-you-need" */
  key: string;
  kind: SourceKind;
  title: string;
  /** Lecture number (transcripts only). */
  lecture: number | null;
  date: string | null;
  /** File name in the kind's folder (material.ts FOLDERS). Textbook sections share one file. */
  file: string;
  /** Textbooks: the indexed pages (missing = all). */
  pages?: PageRange[];
  /** Papers: missing = the student hasn't said yet (ranked as "other"). Not stored in Qdrant, so changing it re-indexes nothing. */
  paperType?: PaperType;
  /** Figure captions: PDF slides and notes only get them when true, .md notes unless false. */
  captions?: boolean;
}

export interface MaterialSource extends Source {
  /** Chunks indexed (for papers: abstract + body). */
  chunks: number;
  /** Figures captioned. */
  figures?: number;
}

export interface ResourceManifest {
  /** Every indexed source. */
  sources: MaterialSource[];
  /** Source key -> chapters the student confirmed. No entry = not tagged yet; [] = belongs to no chapter. */
  tags: Record<string, ChapterId[]>;
}

export interface MaterialMeta {
  builtAt: string;
  /** Build model -> number of topic/merge steps it produced (cached or fresh). */
  models?: Record<string, number>;
  topics: MaterialTopic[];
}

export interface CourseMaterial {
  /** Course name used in the ingest prompts (part of their cache key: changing it redoes every topic call). */
  title: string;
  /** Folder under data/courses/ (and the generated/<dir>.json name). */
  dir: string;
  /** Qdrant collection. */
  collection: string;
  meta: MaterialMeta;
}

export const MATERIAL: CourseMaterial = {
  title: "Intro to LLMs",
  dir: "intro-to-llms",
  collection: "ahead-intro-to-llms",
  meta: meta as MaterialMeta,
};

export const TOPIC_NAMES: string[] = MATERIAL.meta.topics.map((t) => t.name);

/** Resource groups in display order (= ranking order, see ranking.ts). */
export const RESOURCE_GROUPS: { kind: SourceKind; paperType?: PaperType; label: string }[] = [
  { kind: "transcript", label: "Lecture transcripts" },
  { kind: "slides", label: "Slides" },
  { kind: "tutorial", label: "Tutorials" },
  { kind: "notes", label: "Notes" },
  { kind: "paper", paperType: "course", label: "Course papers" },
  { kind: "textbook", label: "Textbook" },
  { kind: "paper", paperType: "other", label: "Other papers" },
  { kind: "paper", label: "Papers to sort: course or other?" },
];

/** "Lecture 1: RAG Pipelines and Retrieval Techniques" / "Week 1: LLM Introduction". */
export function sourceLabel(s: MaterialSource): string {
  if (s.kind !== "transcript") return s.title;
  return s.title === `Lecture ${s.lecture}` ? s.title : `Lecture ${s.lecture}: ${s.title}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Answers come from 4 lecture transcripts, 6 slide decks and 2 course papers." */
export function materialLine(sources: MaterialSource[]): string {
  const count = (k: SourceKind) => sources.filter((s) => s.kind === k).length;
  const course = sources.filter((s) => s.paperType === "course").length;
  const have = [
    count("transcript") && plural(count("transcript"), "lecture transcript"),
    count("slides") && plural(count("slides"), "slide deck"),
    count("tutorial") && plural(count("tutorial"), "tutorial sheet"),
    count("notes") && `${plural(count("notes"), "page")} of your notes`,
    count("textbook") && plural(count("textbook"), "textbook section"),
    course && plural(course, "course paper"),
    count("paper") > course && plural(count("paper") - course, "other paper"),
  ].filter((x): x is string => !!x);
  if (!have.length) return "No course material is indexed yet.";
  return `Answers come from ${have.length > 1 ? `${have.slice(0, -1).join(", ")} and ${have.at(-1)}` : have[0]}.`;
}

export interface NotesCoverage {
  quality: "good" | "partial" | "poor";
  line: string;
}

/**
 * Notes quality, MEASURED (never guessed): the share of the course's topics that at least one of the
 * student's own notes (source keys "N-…") was tagged with at ingest. Paper-only topics are left out.
 */
export function notesCoverage(sources: MaterialSource[]): NotesCoverage {
  const present = new Set(sources.map((s) => s.key));
  const taught = MATERIAL.meta.topics.filter((t) => t.sources.some((k) => !k.startsWith("P-")));
  const missing = taught.filter((t) => !t.sources.some((k) => k.startsWith("N-") && present.has(k))).map((t) => t.name);
  const covered = taught.length - missing.length;
  const share = taught.length ? covered / taught.length : 0;
  const miss = missing.length ? `; missing: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` +${missing.length - 3} more` : ""}` : "";
  return {
    quality: share >= 0.7 ? "good" : share >= 0.4 ? "partial" : "poor",
    line: `Your notes cover ${covered} of ${taught.length} topics${miss}.`,
  };
}

/** Prerequisite topics (names) of the given topic names. */
export function prerequisitesOf(topicNames: string[]): string[] {
  const { topics } = MATERIAL.meta;
  const byName = new Map(topics.map((t) => [t.name.toLowerCase(), t]));
  const byId = new Map(topics.map((t) => [t.id, t]));
  const out = new Set<string>();
  for (const n of topicNames) for (const p of byName.get(n.toLowerCase())?.prerequisites ?? []) {
    const name = byId.get(p)?.name;
    if (name && !topicNames.includes(name)) out.add(name);
  }
  return [...out];
}
