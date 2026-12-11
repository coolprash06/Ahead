// Saved reports of the Class Material Analyst and the Resource Analyst, one per topic: reading the same lecture,
// notes and textbook pages again for the same topic costs tokens and finds nothing new. What depends on the student's
// request (matching, planning, teaching, checking) is never cached.
//
// The files hold passages of the course material, so they live under data/, which is never committed.
// AGENT_CACHE=0 turns it off. Changed material, pasted notes or a new CACHE_VERSION lead to a fresh analysis.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { materialInScope } from "./scope";
import { addEvidence, type Student } from "./state";
import type { Evidence } from "./types";

/** Raise it when the analysts' prompts or results change. */
const CACHE_VERSION = 1;
/** Share of the topic words two requests must have in common to count as the same topic. */
const SAME_TOPIC = 0.75;

interface Entry<T> {
  topic: string[];
  /** The passages the report refers to, with the numbers it uses. */
  evidence: Evidence[];
  report: T;
}

const dir = () => process.env.AGENT_CACHE_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "cache", "agents");
const enabled = () => process.env.AGENT_CACHE !== "0" && !process.env.FORCE_TOOL_FAILURE;

const GENERIC = new Set("a about an and basics concept concepts definition explained explanation for how in into introduction is key language large lesson llm llms main model models of on or overview short summary the their to topic use usage vs what with".split(" "));
export const topicWords = (topic: string) => [...new Set((topic.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !GENERIC.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)))].sort();

export function sameTopic(a: string[], b: string[]): boolean {
  const all = new Set([...a, ...b]).size;
  return all > 0 && a.filter((w) => b.includes(w)).length / all >= SAME_TOPIC;
}

/** Everything besides the topic that the report depends on, as part of the file name. */
async function setting(kind: string, student: Student, depends: string): Promise<string> {
  const sources = (await materialInScope(student.file)).map((s) => `${s.key}:${s.chunks}`);
  return `${kind}-${createHash("sha256").update(JSON.stringify([CACHE_VERSION, sources, student.detailedPapers, student.notes.trim(), depends])).digest("hex").slice(0, 16)}`;
}

/** The saved report for this topic, with its passages numbered for the current session. `renumber` rewrites the numbers in it. */
export async function cached<T>(kind: string, topic: string, student: Student, depends: string, all: Evidence[], renumber: (report: T, n: (old: number) => number) => T): Promise<{ report: T; evidence: Evidence[]; numbers: number[] } | null> {
  if (!enabled()) return null;
  try {
    const prefix = await setting(kind, student, depends);
    const words = topicWords(topic);
    for (const file of (await readdir(dir())).filter((f) => f.startsWith(prefix))) {
      const entry = JSON.parse(await readFile(path.join(dir(), file), "utf8")) as Entry<T>;
      if (!sameTopic(entry.topic, words)) continue;
      const { evidence } = addEvidence(all, entry.evidence);
      const n = (old: number) => evidence.find((e) => e.id === entry.evidence.find((x) => x.n === old)?.id)?.n ?? -1;
      return { report: renumber(entry.report, n), evidence, numbers: entry.evidence.map((e) => n(e.n)) };
    }
  } catch {
    // No cache yet, or a damaged file: the analyst does its work.
  }
  return null;
}

export async function save<T>(kind: string, topic: string, student: Student, depends: string, evidence: Evidence[], report: T): Promise<void> {
  if (!enabled()) return;
  try {
    const entry: Entry<T> = { topic: topicWords(topic), evidence, report };
    const name = `${await setting(kind, student, depends)}-${createHash("sha256").update(entry.topic.join(" ")).digest("hex").slice(0, 8)}.json`;
    await mkdir(dir(), { recursive: true });
    await writeFile(path.join(dir(), name), JSON.stringify(entry));
  } catch (err) {
    // For example a read-only file system: the app works without the cache.
    console.warn("Couldn't save the analysis:", err instanceof Error ? err.message : err);
  }
}
