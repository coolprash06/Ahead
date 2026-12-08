// How search results are ordered by source type. The professor's material is primary:
// lecture transcripts and slides > notes > course papers > textbook > other papers.
// Paper abstracts rank below paper text (0.6 of its weight).

import type { ChunkKind } from "./material";

type RankedType = Exclude<ChunkKind, "image" | "paper" | "abstract"> | "coursePaper" | "courseAbstract" | "otherPaper" | "otherAbstract";

export const RANKING = {
  /** Multiplies each hit's fused (RRF) score. Applied at query time, so changing it needs no re-ingest. */
  weights: {
    transcript: 1,
    slides: 1,
    tutorial: 1,
    notes: 0.85,
    coursePaper: 0.75,
    textbook: 0.65,
    otherPaper: 0.5,
    courseAbstract: 0.45,
    otherAbstract: 0.3,
  } satisfies Record<RankedType, number>,
  /** The professor's own material. */
  primary: ["transcript", "slides", "tutorial"] as ChunkKind[],
  /** At least this many of the results are primary, when that many primary chunks are relevant. */
  minPrimary: 2,
  /** "Relevant" = dense cosine similarity to the question of at least this (RRF scores are ranks, so they can't tell). */
  relevantCosine: 0.35,
};

interface Rankable {
  kind: ChunkKind;
  source: string;
}

/** Figures count as the file they come from: slide decks (keys "S-…") or notes. */
const kindOf = (p: Rankable) => (p.kind === "image" ? (p.source.startsWith("S-") ? "slides" : "notes") : p.kind);
const isPrimary = (h: { payload: Rankable }) => RANKING.primary.includes(kindOf(h.payload));

function weightOf(p: Rankable, coursePapers: string[]): number {
  const kind = kindOf(p);
  const course = coursePapers.includes(p.source);
  if (kind === "paper") return RANKING.weights[course ? "coursePaper" : "otherPaper"];
  if (kind === "abstract") return RANKING.weights[course ? "courseAbstract" : "otherAbstract"];
  return RANKING.weights[kind];
}

/**
 * Weighted top `limit` of the fused hits. If fewer than `minPrimary` are primary, the lowest-ranked other hits make
 * way for the best chunks of `relevantPrimary` (primary chunks above `relevantCosine`, best first).
 * `coursePapers`: source keys of the papers marked "course" in the manifest.
 */
export function rankHits<P extends Rankable>(fused: { id: number; score: number; payload: P }[], relevantPrimary: { id: number; payload: P }[], limit: number, coursePapers: string[]): P[] {
  const top: { id: number; payload: P }[] = fused
    .map((h) => ({ ...h, score: h.score * weightOf(h.payload, coursePapers) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const missing = Math.max(0, Math.min(RANKING.minPrimary, limit) - top.filter(isPrimary).length);
  for (const extra of relevantPrimary.filter((h) => !top.some((t) => t.id === h.id)).slice(0, missing)) {
    if (top.length >= limit) top.splice(top.findLastIndex((h) => !isPrimary(h)), 1);
    top.push(extra);
  }
  return top.map((h) => h.payload);
}
