// Which course material the agents may use: everything, the one file the student picked, or with DEMO_MODE=1
// only the files of the demo topic (fine-tuning and quantization), so a session needs few calls.

import { CHAPTERS } from "../course";
import type { MaterialSource } from "../rag/courses";
import { loadManifest } from "../rag/manifest";
import type { Origin } from "./types";

/** Lecture 3, my notes on it, the textbook chapter. Lecture 2 is the only one that mentions MCP: needed to check a claim about it. */
const DEMO_SOURCES = ["L3", "N-intro-to-llm-s-ppt-1", "B-ai-engineering-finetuning", "L2"];

export const demoSources = () => (process.env.DEMO_MODE === "1" ? DEMO_SOURCES : null);

/**
 * How much the agents read and how often they may search. DEMO_MODE keeps a session small: fewer and shorter excerpts,
 * one textbook search, and no web checks that the student didn't ask for.
 */
const FULL = { lectureWords: 1500, notesWords: 900, perQuery: [5, 4, 3], searches: 2, matcherSearch: true, evidence: 6, webChecks: 1, short: false };
const DEMO: typeof FULL = { lectureWords: 700, notesWords: 350, perQuery: [3, 3, 2], searches: 1, matcherSearch: false, evidence: 5, webChecks: 0, short: true };
export const limits = () => (process.env.DEMO_MODE === "1" ? DEMO : FULL);

const ORIGIN: Record<MaterialSource["kind"], Origin> = { transcript: "lecture", notes: "notes", textbook: "textbook", slides: "slides", tutorial: "slides", paper: "paper" };
export const originOf = (s: Pick<MaterialSource, "kind">) => ORIGIN[s.kind];

export async function materialInScope(file: string | null): Promise<MaterialSource[]> {
  const demo = demoSources();
  const { sources } = await loadManifest();
  return sources.filter((s) => (!demo || demo.includes(s.key)) && (!file || s.key === file));
}

/** Subjects to offer when the student names none. */
export const suggestions = () => (demoSources() ? ["Fine-tuning and quantization, a short overview", "Number formats and training memory", "LoRA and QLoRA"] : CHAPTERS.map((c) => c.title));
