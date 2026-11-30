// Which courses have searchable material, and the topic map derived from it at
// ingest (generated/*.json, written by `npm run ingest`). Safe to import on
// the client: no transcript text lives here, only lecture titles and topics.

import llmMeta from "./generated/intro-to-llms.json";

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

export interface MaterialSource {
  key: string;
  kind: "transcript" | "slides" | "notes" | "paper";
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
  dir: string;
  collection: string;
  meta: MaterialMeta;
}

export const MATERIAL: Record<string, CourseMaterial> = {
  llm: { courseId: "llm", dir: "intro-to-llms", collection: "ahead-intro-to-llms", meta: llmMeta as MaterialMeta },
};

export function materialFor(courseId: string): CourseMaterial | undefined {
  return MATERIAL[courseId];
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
