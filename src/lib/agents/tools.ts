// The tools the agents can call (native function calling): their schemas, and what they do.
//
// Who may call what: Class Analyst = read_class_material; Resource Analyst and Matcher = knowledge_base_search;
// Verifier = knowledge_base_search, calculate; Web Validator = the search tools of the MCP server (mcp.ts);
// Tutor = export_notes. The report_* / submit_* tools are how an agent hands in its result.
// A tool that throws fails its task (or is reported back to the agent), and the Planner reacts.

import { z } from "zod";
import { norm } from "../ai/chat";
import type { ToolSpec } from "../llm";
import { MATERIAL } from "../rag/courses";
import type { Chunk } from "../rag/material";
import { hybridSearch, searchSources, topSimilarity, type SearchScope } from "../rag/qdrant";
import { evaluate } from "./calculate";
import { failIfForced } from "./failures";
import { notesMarkdown, notesPdf, storeFile } from "./notes";
import { limits, materialInScope, originOf } from "./scope";
import type { State, Student } from "./state";
import { CHECK_VERDICTS, COVERAGE, EXPORT_FORMATS, type Evidence, type ExportFile, type ExportFormat, type Origin, type WebResult } from "./types";

const spec = <T extends z.ZodType>(name: string, description: string, schema: T) => ({ name, description, schema }) satisfies ToolSpec;
const ids = (what: string) => z.array(z.number().int()).describe(what);

// ---------- schemas ----------

export const KB_SEARCH = spec(
  "knowledge_base_search",
  "Search the course material (textbook, slides, lectures, papers). Several queries at once are fine.",
  z.object({ queries: z.array(z.string()).min(1).describe("1-4 queries, each 3-10 words a textbook would use, each about something different") }),
);
export const CALCULATE = spec(
  "calculate",
  "Exact arithmetic. Use it before judging a sentence that contains a calculation.",
  z.object({ expressions: z.array(z.string()).min(1).describe('plain arithmetic only, e.g. "7e9 * 2 / 1e9"') }),
);
export const REPORT_RESOURCES = spec(
  "report_resources",
  "Finish: hand the relevant passages to the other agents.",
  z.object({
    topics: z
      .array(z.object({ title: z.string(), summary: z.string().describe("1-2 sentences: what the passages say, with the key numbers"), ids: ids("passages that help teach it, best first, at most 4") }))
      .describe("one entry per topic you were given that has relevant passages, with the same title; without given topics: 1-4 of your own"),
    missing: z.string().nullable().default(null).describe("what the passages don't cover, else null"),
  }),
);
export const SUBMIT_MAP = spec(
  "submit_topic_map",
  "Finish: the topic map the lesson is planned from.",
  z.object({
    topics: z.array(
      z.object({
        title: z.string(),
        summary: z.string().describe("1-2 sentences, from the given material only"),
        ids: ids("lecture, notes and textbook passages for this topic, best first, at most 6"),
        in_notes: z.enum(COVERAGE).describe("do the student's notes cover what lecture and textbook say about it?"),
        gap: z.string().nullable().default(null).describe("what the student's notes lack on this topic, one sentence; null if nothing"),
      }),
    ),
    conflicts: z
      .array(z.object({ topic: z.string(), a_id: z.number().int().describe("passage of the notes or lecture"), a_claim: z.string(), b_id: z.number().int().describe("passage of the other source"), b_claim: z.string() }))
      .default([])
      .describe("statements that can't both be true; [] if none"),
  }),
);
export const SUBMIT_VERDICTS = spec(
  "submit_verdicts",
  "Finish: one verdict for every numbered sentence.",
  z.object({
    verdicts: z.array(
      z.object({
        s: z.number().int().describe("sentence number"),
        verdict: z.enum(["supported", "unsupported", "contradicted", "no_claim"]),
        id: z.number().int().nullable().default(null).describe("the passage that supports or contradicts it"),
        quote: z.string().nullable().default(null).describe("supported / contradicted: 4-15 words copied exactly from that passage"),
        why: z.string().nullable().default(null).describe("unsupported / contradicted: what is wrong, one short sentence"),
        check: z.string().nullable().default(null).describe("unsupported only: a definition, number or name worth looking up on the web, as one statement; else null"),
      }),
    ),
  }),
);
export const SUBMIT_CHECK = spec(
  "submit_claim_check",
  "Finish: the verdict on the claim.",
  z.object({
    verdict: z.enum(CHECK_VERDICTS).describe("supported / contradicted only if a passage states it directly; a passage that only mentions the subject = not_confirmed"),
    statement: z.string().describe("1-3 sentences for the student: what the passages say about the claim, the correction if it is wrong, or what they don't cover"),
    id: z.number().int().nullable().default(null).describe("the passage that decides it"),
    quote: z.string().nullable().default(null).describe("4-15 words copied exactly from that passage"),
  }),
);
export const EXPORT = spec("export_notes", "Save the session's notes, with citations, as a file the student can download. The student has to approve it.", z.object({ title: z.string().describe("short title for the notes"), format: z.enum(EXPORT_FORMATS) }));
/** Called by the Class Material Analyst's own code, always first: it has nothing to decide without the material. */
export const READ_CLASS = "read_class_material";

// ---------- course material ----------

/** Below this cosine similarity even the closest chunk is off topic (measured: off-topic questions reach 0.25, real ones start around 0.3). */
const MIN_SIMILARITY = 0.27;

type ChunkPayload = Chunk & { cite: string };
export type NewEvidence = Omit<Evidence, "n">;

const fromChunk = (c: ChunkPayload, origin: Origin): NewEvidence => ({ id: c.id, origin, label: c.cite, section: c.section, passage: `${c.text.split(/\s+/).slice(0, 40).join(" ")}…`, text: c.text, source: c.source, page: c.page ?? null, pageLabel: c.pageLabel ?? null, image: c.image ?? null, url: null });

/** Hybrid search (dense + BM25) for every query; passages close to none of them are left out. `without`: origins another agent already covers. */
export async function knowledgeBaseSearch(args: z.infer<typeof KB_SEARCH.schema>, student: Student, without: Origin[] = []): Promise<NewEvidence[]> {
  failIfForced(KB_SEARCH.name);
  const sources = (await materialInScope(student.file)).filter((s) => !without.includes(originOf(s)));
  if (!sources.length) return [];
  const origin = new Map(sources.map((s) => [s.key, originOf(s)]));
  const coursePapers = sources.filter((s) => s.paperType === "course").map((s) => s.key);
  const scope: SearchScope = sources.length === 1 ? { file: sources[0]!.key } : { sources: sources.map((s) => s.key) };
  const queries = [...new Set(args.queries.map((q) => q.trim().slice(0, 300)).filter(Boolean))].slice(0, 4);
  const limit = limits().perQuery[Math.min(queries.length, 3) - 1] ?? 3;
  const found = await Promise.all(
    queries.map(async (q) => {
      const [similarity, chunks] = await Promise.all([topSimilarity(MATERIAL.collection, q, scope), hybridSearch<ChunkPayload>(MATERIAL.collection, q, { limit, fullPapers: [...coursePapers.map((k) => k.replace(/^P-/, "")), ...student.detailedPapers], coursePapers, scope })]);
      return similarity < MIN_SIMILARITY ? [] : chunks;
    }),
  );
  const seen = new Set<string>();
  return found.flat().flatMap((c) => (seen.has(c.id) ? [] : (seen.add(c.id), [fromChunk(c, origin.get(c.source) ?? "textbook")])));
}

/** The parts of the lecture transcripts and the student's notes that are about the subject, in reading order. Together with the answer, they have to stay below 8k tokens a minute. */
export async function readClassMaterial(subject: string, student: Student): Promise<NewEvidence[]> {
  failIfForced(READ_CLASS);
  const sources = await materialInScope(student.file);
  const read = async (origin: Origin, words: number) => {
    const keys = sources.filter((s) => originOf(s) === origin).map((s) => s.key);
    const hits = keys.length ? await searchSources<ChunkPayload>(MATERIAL.collection, subject, keys, 40, MIN_SIMILARITY) : [];
    let left = words;
    return hits
      .filter((h) => (left -= h.payload.text.split(/\s+/).length) >= 0)
      .sort((a, b) => a.id - b.id)
      .map((h) => fromChunk(h.payload, origin));
  };
  const [lecture, notes] = await Promise.all([read("lecture", limits().lectureWords), read("notes", limits().notesWords)]);
  const pasted = student.notes.trim();
  const added: NewEvidence[] = pasted ? [{ id: `pasted:${pasted}`, origin: "notes", label: "My notes (added in this session)", section: null, passage: pasted, text: pasted, source: "", page: null, url: null }] : [];
  return [...lecture, ...added, ...notes];
}

export const webEvidence = (r: WebResult): NewEvidence => ({ id: r.url, origin: "web", label: `Web: ${r.title}`, section: new URL(r.url).hostname, passage: r.snippet, text: r.snippet, source: "", page: null, url: r.url });

// ---------- calculate ----------

export function calculate({ expressions }: z.infer<typeof CALCULATE.schema>): string {
  failIfForced(CALCULATE.name);
  return expressions
    .slice(0, 8)
    .map((x) => {
      try {
        return `${x} = ${evaluate(x)}`;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    })
    .join("; ");
}

// ---------- export_notes ----------

export async function exportNotes(title: string, format: ExportFormat, s: State): Promise<ExportFile[]> {
  const wanted = format === "both" ? (["pdf", "markdown"] as const) : [format];
  for (const f of wanted) failIfForced(EXPORT.name, f);
  const markdown = notesMarkdown(title, s.feed, s.evidence, s.plan);
  const name = norm(title).replace(/ /g, "-").slice(0, 60) || "notes";
  const data = await Promise.all(wanted.map(async (f) => (f === "pdf" ? { name: `${name}.pdf`, type: "application/pdf", bytes: await notesPdf(title, markdown) } : { name: `${name}.md`, type: "text/markdown; charset=utf-8", bytes: new TextEncoder().encode(markdown) })));
  return data.map((d) => storeFile(d.name, d.type, d.bytes));
}
