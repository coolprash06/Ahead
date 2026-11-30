// Which courses have searchable material, and the topic map derived from it at
// ingest (generated/*.json, written by `npm run ingest`). Safe to import on
// the client: no transcript text lives here, only lecture titles and topics.

import llmMeta from "./generated/intro-to-llms.json";
import osMeta from "./generated/os.json";
import poplMeta from "./generated/popl.json";
import tocMeta from "./generated/toc.json";

export interface MaterialTopic {
  id: string;
  name: string;
  summary: string;
  /** Lectures (transcripts) that cover it. */
  lectures: number[];
  /** Source keys that cover it (transcripts "L1", slides "S-…", notes "N-…", papers "P-…"). */
  sources?: string[];
  /** Topic ids this one builds on (the lite knowledge graph). */
  prerequisites: string[];
  /** Course-material chunks tagged with it (transcripts, slides, notes, figures; not papers): a rough "time spent" signal. */
  chunkCount: number;
}

export type SourceKindMeta = "transcript" | "slides" | "tutorial" | "notes" | "paper";

export interface MaterialSource {
  key: string;
  kind: SourceKindMeta;
  title: string;
  lecture: number | null;
  /** Chunks indexed (for papers: abstract + body). */
  chunks: number;
  /** Notes: figures captioned. */
  figures?: number;
}

export interface MaterialMeta {
  builtAt: string | null;
  lectures: { n: number; date: string | null; title: string; chunks: number; slides: boolean }[];
  /** Every indexed source (older maps: absent). */
  sources?: MaterialSource[];
  topics: MaterialTopic[];
}

export interface CourseMaterial {
  courseId: string;
  /** Course name used in ingest / predictor prompts. */
  title: string;
  /** Folder under data/courses/ (and the generated/<dir>.json name). */
  dir: string;
  /** Qdrant collection (one per subject; every point also carries `course` and every search filters on it). */
  collection: string;
  meta: MaterialMeta;
}

/** The subjects, in nav order. Every subject has a folder, a collection and a (possibly empty) topic map. */
export const MATERIAL: Record<string, CourseMaterial> = {
  llm: { courseId: "llm", title: "Intro to LLMs", dir: "intro-to-llms", collection: "ahead-intro-to-llms", meta: llmMeta as MaterialMeta },
  os: { courseId: "os", title: "Operating Systems", dir: "os", collection: "ahead-os", meta: osMeta as MaterialMeta },
  ppl: { courseId: "ppl", title: "Principles of Programming Languages", dir: "popl", collection: "ahead-popl", meta: poplMeta as MaterialMeta },
  toc: { courseId: "toc", title: "Theory of Computation", dir: "toc", collection: "ahead-toc", meta: tocMeta as MaterialMeta },
};

export function materialFor(courseId: string): CourseMaterial | undefined {
  return MATERIAL[courseId];
}

/** Course id from an id or a folder name ("popl" -> "ppl"), for the CLI scripts. */
export function resolveCourseId(arg: string): string | undefined {
  const a = arg.toLowerCase();
  return MATERIAL[a] ? a : Object.values(MATERIAL).find((m) => m.dir === a)?.courseId;
}

/** Material folders a subject can have (data/courses/<dir>/<folder>/). */
export const MATERIAL_FOLDERS = [
  { folder: "transcripts", kind: "transcript", label: "lecture transcripts (.txt)" },
  { folder: "slides", kind: "slides", label: "slide decks (.pdf)" },
  { folder: "tutorials", kind: "tutorial", label: "tutorial sheets (.pdf)" },
  { folder: "notes", kind: "notes", label: "your notes (.md)" },
  { folder: "papers", kind: "paper", label: "research papers (.pdf)" },
  { folder: "past-papers", kind: null, label: "past exam papers (.pdf)" },
] as const;

export interface MaterialStatus {
  /** "full" = taught material + notes; "partial" = something indexed but gaps; "empty" = nothing indexed. */
  level: "full" | "partial" | "empty";
  counts: Record<SourceKindMeta, number>;
  hasPastPapers: boolean;
  /** "2 slide decks" etc., for "Answers come from …". */
  have: string[];
  /** Folders with nothing in them, e.g. "lecture transcripts (.txt)". */
  missing: string[];
  /** One line for the course page, e.g. "Answers come from 2 slide decks only." */
  line: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a subject's ingested material covers and what's missing (from the committed topic map + predictions). */
export function materialStatus(m: CourseMaterial | undefined, pastPaperExams = 0): MaterialStatus {
  const src = m?.meta.sources ?? [];
  const counts = { transcript: 0, slides: 0, tutorial: 0, notes: 0, paper: 0 } as Record<SourceKindMeta, number>;
  for (const x of src) counts[x.kind] = (counts[x.kind] ?? 0) + 1;
  // Older maps have lectures but no sources list.
  if (!src.length && m?.meta.lectures.length) counts.transcript = m.meta.lectures.length;
  const have = [
    counts.transcript && plural(counts.transcript, "lecture transcript"),
    counts.slides && plural(counts.slides, "slide deck"),
    counts.tutorial && plural(counts.tutorial, "tutorial sheet"),
    counts.notes && `${plural(counts.notes, "page")} of your notes`,
    counts.paper && plural(counts.paper, "paper abstract"),
  ].filter((x): x is string => !!x);
  const hasPastPapers = pastPaperExams > 0;
  const missing = MATERIAL_FOLDERS.filter((f) => (f.kind ? !counts[f.kind] : !hasPastPapers)).map((f) => `${f.folder}/ (${f.label})`);
  const taught = counts.transcript + counts.slides + counts.tutorial;
  const level: MaterialStatus["level"] = !have.length ? "empty" : taught && counts.notes && hasPastPapers ? "full" : "partial";
  const list = have.length > 1 ? `${have.slice(0, -1).join(", ")} and ${have.at(-1)}` : (have[0] ?? "");
  const line = level === "empty" ? "No course material yet: answers, topics and predictions need it." : level === "partial" ? `Answers come from ${list} only.` : `Answers come from ${list}.`;
  return { level, counts, hasPastPapers, have, missing, line };
}

export interface NotesCoverage {
  /** "unknown" = the topic map predates per-source tracking (re-ingest to measure). */
  state: "none" | "measured" | "unknown" | "no-topics";
  notes: number;
  covered: number;
  total: number;
  /** Topic names no note of yours covers (taught-material topics only). */
  missing: string[];
  quality: "good" | "partial" | "poor" | null;
  line: string;
}

/**
 * Notes quality, MEASURED (never guessed): the share of this subject's topics that at least one of the
 * student's own notes (source keys "N-…") was tagged with at ingest. Paper-only topics are left out.
 */
export function notesCoverage(m: CourseMaterial | undefined, short = "your"): NotesCoverage {
  const meta = m?.meta;
  const noteCount = meta?.sources?.filter((s) => s.kind === "notes").length ?? 0;
  const base = { notes: noteCount, covered: 0, total: 0, missing: [] as string[], quality: null };
  if (!meta || !meta.topics.length) return { ...base, state: "no-topics", line: noteCount ? `${noteCount} notes, but no topic map yet.` : "No topic map yet, so notes coverage can't be measured." };
  if (!meta.sources) return { ...base, state: "unknown", total: meta.topics.length, line: "Re-ingest with your notes to measure how many topics they cover." };
  const taught = meta.topics.filter((t) => (t.sources ?? []).some((k) => !k.startsWith("P-")));
  const total = taught.length;
  if (!noteCount) return { ...base, state: "none", total, missing: taught.map((t) => t.name), line: `No notes yet: add them to notes/ (0 of ${total} topics covered).` };
  const missing = taught.filter((t) => !(t.sources ?? []).some((k) => k.startsWith("N-"))).map((t) => t.name);
  const covered = total - missing.length;
  const share = total ? covered / total : 0;
  const quality = share >= 0.7 ? "good" : share >= 0.4 ? "partial" : "poor";
  const miss = missing.length ? `; missing: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` +${missing.length - 3} more` : ""}` : "";
  return { state: "measured", notes: noteCount, covered, total, missing, quality, line: `${short} notes cover ${covered} of ${total} topics${miss}.` };
}

/** Prerequisite topics (names) of the given topic names. */
export function prerequisitesOf(m: MaterialMeta, topicNames: string[]): string[] {
  const byName = new Map(m.topics.map((t) => [t.name.toLowerCase(), t]));
  const byId = new Map(m.topics.map((t) => [t.id, t]));
  const out = new Set<string>();
  for (const n of topicNames) for (const p of byName.get(n.toLowerCase())?.prerequisites ?? []) {
    const name = byId.get(p)?.name;
    if (name && !topicNames.includes(name)) out.add(name);
  }
  return [...out];
}
