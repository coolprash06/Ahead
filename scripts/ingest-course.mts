// Re-ingest the course material into Qdrant and re-derive its topic map.
//
//   npm run ingest
//   npm run ingest -- --dry-run      (read + chunk only: prints sources, chunks, figures; no AI, no Qdrant)
//   npm run ingest -- --no-images    (skip figure captions)
//   npm run ingest -- --no-topics    (re-index only, keep the current topic map; chunks get no topic tags)
//   npm run ingest -- --textbook     (ONLY add or refresh the textbook sections of src/lib/rag/textbook.ts; everything
//                                     else in the index stays; no AI calls; add --dry-run to preview)
//
// 1. Reads data/courses/<dir>/ (see src/lib/rag/material.ts): transcripts, slides, tutorials, notes (Obsidian), papers
//    (abstract; body indexed for "discussed in detail"), and the textbooks already in the manifest (their page ranges
//    only: no figures, no topics).
// 2. Figures: every ![[image.png]] embedded in a note (and, for uploads that asked for it, every picture in the PDF) is captioned once by the vision model
//    (qwen/qwen3.8-27b), cached by file hash in data/courses/<dir>/.cache/captions.json, and indexed as a
//    chunk = caption + the note text around it. Failures are skipped with a warning.
// 3. Topics (build model: BUILD_MODEL, default Gemini Flash; samples per segment, not full text):
//    a. one call per source (each lecture transcript, slide deck, note; all paper abstracts together):
//       its topics + which chunks teach each (a second small call assigns chunks the first one skipped);
//    b. merge: the model only GROUPS source topics (by short ids T1, T2…), reusing the current map's topic
//       names where it is the same topic (keeps the twin's topic names stable). Code guarantees every source
//       topic survives. Merged in batches if the list is too long for the free-tier token limit.
//    c. fails loudly if a source ends up with no topic or <90% of chunks were assigned by the model.
//    Model: BUILD_MODEL (else GROQ_BUILD_MODEL, else GEMINI_MODEL = gemini-3.8-flash). RESUMABLE: every topic/merge call is cached
//    by model + prompt in data/courses/<dir>/.cache/topics.json, and the daily-quota error stops the run at
//    once, so re-running after a crash skips finished sources (a changed file changes its prompt = re-done).
//    Paper body chunks inherit their paper abstract's topics and never count toward a topic's chunkCount.
// 4. Recreates the Qdrant collection and upserts every chunk (hybrid: dense MiniLM + BM25).
// 5. Writes src/lib/rag/generated/<dir>.json (topic map) and <dir>.resources.json (sources; chapter tags are kept).
//    No material text in either.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BUILD_MODEL, extractJson, isGemini } from "../src/lib/llm";
import { MATERIAL, type MaterialMeta, type MaterialTopic, type Source, type SourceKind } from "../src/lib/rag/courses";
import { captionFigures, indexSource, patient, sourceEntry, toPoints } from "../src/lib/rag/indexing";
import { loadManifest, updateManifest } from "../src/lib/rag/manifest";
import { citeLabel, loadMaterial, loadSource, type Chunk } from "../src/lib/rag/material";
import { recreateCollection, upsertTexts } from "../src/lib/rag/qdrant";
import { TEXTBOOK } from "../src/lib/rag/textbook";

process.env.LLM_NO_FALLBACK = "1"; // topic quality: the build model only (BUILD_MODEL, default Gemini Flash), we wait out per-minute limits instead
const MIN_COVERAGE = 0.9;
// Listing chars per merge call: Groq free tier ~8k tokens/min -> ~2.3k tokens; Gemini has room for the whole list in
// one call (a single global view also groups better than batches).
const MERGE_BUDGET_CHARS = isGemini(BUILD_MODEL()) ? 40_000 : 9000;
const log = (msg: string) => console.log(`  ${msg}`);
const clean = (s: string) => s.replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
const norm = (s: string) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// ---------- resumable LLM steps ----------
// Every topic/merge call is cached by (model + prompt) in data/courses/<dir>/.cache/topics.json, so a run that
// dies (daily quota, crash) resumes on re-run: finished sources and merges cost nothing the second time.

let stepFile = "";
let steps: Record<string, unknown> = {};
let stepHits = 0;

/** Which model produced each step this run used (cached or fresh): written into the topic map as `models`. */
const usedModels = new Map<string, number>();
// BUILD_CACHE_MODELS=a,b: also reuse cached steps another model already finished (e.g. after one model's daily
// quota ran out mid-run). The topic map then records every model that built it, so a mix is never silent.
const CACHE_MODELS = (process.env.BUILD_CACHE_MODELS ?? "").split(",").map((m) => m.trim()).filter(Boolean);

async function buildJson<T>(label: string, opts: Omit<Parameters<typeof extractJson<T>>[0], "model">): Promise<{ data: T }> {
  const model = BUILD_MODEL();
  const keyFor = (m: string) => createHash("sha256").update([m, opts.schemaName, opts.system, opts.user].join("\n")).digest("hex").slice(0, 32);
  for (const m of [model, ...CACHE_MODELS]) {
    const k = keyFor(m);
    if (k in steps) {
      stepHits++;
      usedModels.set(m, (usedModels.get(m) ?? 0) + 1);
      return { data: opts.schema.parse(steps[k]) };
    }
  }
  const key = keyFor(model);
  const { data } = await patient(label, () => extractJson({ ...opts, model }), log);
  usedModels.set(model, (usedModels.get(model) ?? 0) + 1);
  steps[key] = data;
  await mkdir(path.dirname(stepFile), { recursive: true });
  await writeFile(stepFile, JSON.stringify(steps) + "\n");
  return { data };
}

// ---------- a. per-source topics ----------

/** A unit the topic step reads at once: one transcript / slide deck / note, or all paper abstracts. */
interface Unit {
  key: string;
  code: string; // short label for the merge listing: L1, S2, N3, P
  label: string; // legend line
  kind: "transcript" | "slides" | "tutorial" | "notes" | "abstracts";
  chunks: Chunk[];
}

export interface LectureTopic {
  key: string; // "L1#0"
  /** Unit key (source key, or "papers"). */
  source: string;
  name: string;
  summary: string;
  chunks: string[];
}

const LectureTopics = z.object({
  topics: z.array(z.object({ name: z.string(), summary: z.string(), chunks: z.array(z.string()) })),
});
const Assign = z.object({ assignments: z.array(z.object({ chunk: z.string(), topic: z.number().int() })) });

// ---------- samples instead of full outlines (token budget) ----------
// The topic step reads SEGMENTS (up to 2 consecutive chunks of the same section; figures alone), each shown as a short
// sample: ~12 fresh words per chunk (the 1-sentence overlap with the previous chunk and any running page header
// removed) + 5 distinctive key terms (TF-IDF over the whole course). The model assigns segment ids (s1, s2…);
// code expands them back to chunk ids, so coverage is still checked per chunk.

const SAMPLE_WORDS = 12;
const KEY_TERMS = 5;
const STOP = new Set(
  "the and for are but not you all any can had her was one our out has him his how its may new now old see two way who did get let put say she too use that this with have from they will would there their what about which when make like time just know take into year your good some could them than then look only come over think also back after work first well even want because these give most very more other such where those many here been were said each much does should used using called going lot okay right yeah mean thing things something basically actually suppose word words example".split(" "),
);
const termsOf = (s: string) => s.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g)?.filter((w) => !STOP.has(w)) ?? [];
/** "P R O M P T E N G" -> "PROMPTENG": letter-spaced headings in some slide PDFs. */
const unspace = (s: string) => s.replace(/\b(?:\p{L} ){3,}\p{L}\b/gu, (m) => m.replace(/ /g, ""));

export interface Segment {
  id: string;
  chunks: Chunk[];
}

export function segmentsOf(u: Pick<Unit, "kind" | "chunks">): Segment[] {
  const out: Segment[] = [];
  for (const c of u.chunks) {
    const last = out.at(-1);
    const head = last?.chunks[0];
    if (u.kind !== "abstracts" && last && head && last.chunks.length < 2 && c.kind !== "image" && head.kind !== "image" && head.section === c.section) last.chunks.push(c);
    else out.push({ id: `s${out.length + 1}`, chunks: [c] });
  }
  return out;
}

/** Document frequency over every chunk the topic step reads (for key terms). */
let DF = new Map<string, number>();
let DOCS = 1;
function buildDf(all: Chunk[]) {
  DF = new Map();
  DOCS = all.length || 1;
  for (const c of all) for (const w of new Set(termsOf(c.text))) DF.set(w, (DF.get(w) ?? 0) + 1);
}

/** Words that open most chunks of a source (running page header), to strip from samples. */
function runningHeader(cs: Chunk[]): string[] {
  if (cs.length < 4) return [];
  const starts = cs.map((c) => unspace(c.text).split(/\s+/));
  const head: string[] = [];
  for (let i = 0; i < 12; i++) {
    const w = starts[0]![i];
    if (!w || starts.filter((s) => s[i] === w).length < cs.length * 0.5) break;
    head.push(w);
  }
  return head;
}

function sampleOf(c: Chunk, header: string[], words: number): string {
  if (c.kind === "abstract") return c.text.split(/\s+/).slice(0, 70).join(" ");
  if (c.kind === "image") return c.text.replace(/^Figure:\s*/, "Figure: ").split(/\s+/).slice(0, words + 6).join(" ");
  let ws = unspace(c.text).split(/\s+/);
  if (header.length && header.every((w, i) => ws[i] === w)) ws = ws.slice(header.length);
  if (c.kind === "transcript" || c.kind === "notes") {
    // drop the overlap sentence (the previous chunk's last sentence) when the chunk has more than one sentence
    const text = ws.join(" ");
    const cut = text.search(/[.?!]\s+\S/);
    if (cut > 0 && cut < text.length * 0.5) ws = text.slice(cut + 1).trim().split(/\s+/);
  }
  return ws.slice(0, words).join(" ");
}

function keyTerms(cs: Chunk[], header: string[]): string[] {
  const skip = new Set(header.map((w) => w.toLowerCase()));
  const tf = new Map<string, number>();
  for (const c of cs) for (const w of termsOf(unspace(c.text))) if (!skip.has(w)) tf.set(w, (tf.get(w) ?? 0) + 1);
  return [...tf.entries()]
    .filter(([w]) => (DF.get(w) ?? 1) / DOCS < 0.3)
    .map(([w, n]) => [w, n * Math.log(DOCS / (DF.get(w) ?? 1))] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, KEY_TERMS)
    .map(([w]) => w);
}

/** One line per segment: "s3 [Section]: sample … sample | terms: a, b, c". */
function outlineOf(segs: Segment[], header: string[]): string {
  return segs
    .map((s) => {
      const sec = s.chunks[0]!.section;
      const sample = s.chunks.map((c) => sampleOf(c, header, SAMPLE_WORDS)).join(" … ");
      const terms = s.chunks[0]!.kind === "abstract" ? [] : keyTerms(s.chunks, header);
      return `${s.id}${sec ? ` [${sec.slice(0, 60)}]` : ""}: ${sample}…${terms.length ? ` | terms: ${terms.join(", ")}` : ""}`;
    })
    .join("\n");
}

const UNIT_TEXT: Record<Unit["kind"], string> = {
  transcript: "one lecture transcript (speech-to-text, may have typos)",
  slides: "one lecture slide deck (text extracted per page)",
  tutorial: "one tutorial sheet (problems and worked solutions, text extracted per page)",
  notes: "one page of a student's study notes (figure descriptions included)",
  abstracts: "the abstracts of the research papers on the course reading list",
};

function topicCount(u: Unit): string {
  if (u.kind === "abstracts") return "1-2 topics per paper";
  const n = Math.round(u.chunks.length / 9);
  return u.kind === "notes" ? `about ${Math.min(5, Math.max(1, n))} topics` : `about ${Math.min(6, Math.max(2, n))} topics`;
}

/** The topic-step prompt for one unit (exported for the token audit: eval/out/token-audit.mts). */
export function unitPrompt(u: Unit, title = MATERIAL.title) {
  const segs = segmentsOf(u);
  const header = runningHeader(u.chunks);
  return {
    segs,
    header,
    topicTarget: u.kind === "abstracts" ? u.chunks.length : Math.min(u.kind === "notes" ? 5 : 6, Math.max(u.kind === "notes" ? 1 : 2, Math.round(u.chunks.length / 9))),
    system:
      `You map ${UNIT_TEXT[u.kind]} from an '${title}' university course to the topics it teaches. Each line is one segment: ` +
      "a short sample of its text + its distinctive key terms. " +
      `Return ${topicCount(u)} (the main subjects a student would ask about or be examined on), ` +
      "each a short textbook-style name (e.g. 'Quantization', 'Recurrent Neural Networks', 'Self-attention'), a one-sentence summary, " +
      "and the ids of the segments that teach it (s1, s2…). EVERY segment id must appear under at least one topic.",
    user: `${u.label}\n\n${outlineOf(segs, header)}`,
  };
}

async function unitTopics(u: Unit) {
  const p = unitPrompt(u);
  const segById = new Map(p.segs.map((s) => [s.id, s]));
  const expand = (ids: string[]) => [...new Set(ids.flatMap((x) => segById.get(x.trim().toLowerCase())?.chunks.map((c) => c.id) ?? []))];
  const { data } = await buildJson(u.code, { schema: LectureTopics, schemaName: "source_topics", reasoningEffort: "low", system: p.system, user: p.user });
  const topics = data.topics.map((t) => ({ name: clean(t.name), summary: clean(t.summary), chunks: expand(t.chunks) })).filter((t) => t.name);
  if (!topics.length) throw new Error(`${u.label}: the model returned no topics.`);

  const missing = p.segs.filter((s) => !topics.some((t) => s.chunks.some((c) => t.chunks.includes(c.id))));
  if (missing.length) {
    const { data: a } = await buildJson(`${u.code} assign`, {
      schema: Assign,
      schemaName: "assign_chunks",
      reasoningEffort: "low",
      system: "Assign each course-material segment (id s1, s2…: a text sample + key terms) to the best-fitting topic number. Every segment gets exactly one topic.",
      user: `Topics:\n${topics.map((t, i) => `${i + 1}. ${t.name}: ${t.summary}`).join("\n")}\n\nSegments:\n${outlineOf(missing, p.header)}`,
    });
    for (const x of a.assignments) {
      const t = topics[x.topic - 1];
      if (t) for (const cid of expand([x.chunk])) if (!t.chunks.includes(cid)) t.chunks.push(cid);
    }
  }
  return topics;
}

/** Units the topic step reads. Left out: paper bodies (they inherit their abstract's topics) and textbooks (the topic map is the lectures'). */
export function buildUnits(sources: Source[], chunks: Chunk[]): Unit[] {
  const units: Unit[] = [];
  let sN = 0;
  let uN = 0;
  let nN = 0;
  for (const s of sources) {
    const cs = chunks.filter((c) => c.source === s.key && c.kind !== "abstract" && c.kind !== "paper");
    if (!cs.length) continue;
    if (s.kind === "transcript") units.push({ key: s.key, code: `L${s.lecture}`, label: `Lecture ${s.lecture}: ${s.title}`, kind: "transcript", chunks: cs });
    else if (s.kind === "slides") units.push({ key: s.key, code: `S${++sN}`, label: `Slides: ${s.title}`, kind: "slides", chunks: cs });
    else if (s.kind === "tutorial") units.push({ key: s.key, code: `U${++uN}`, label: `Tutorial: ${s.title}`, kind: "tutorial", chunks: cs });
    else if (s.kind === "notes") units.push({ key: s.key, code: `N${++nN}`, label: `Notes: ${s.title}`, kind: "notes", chunks: cs });
  }
  const abstracts = chunks.filter((c) => c.kind === "abstract");
  if (abstracts.length) units.push({ key: "papers", code: "P", label: `Paper abstracts: ${sources.filter((s) => s.kind === "paper").map((s) => s.title).join("; ")}`, kind: "abstracts", chunks: abstracts });
  buildDf(units.flatMap((u) => u.chunks));
  return units;
}

// ---------- b. merge (grouping by id; survival enforced in code) ----------

interface Group {
  name: string;
  summary: string;
  members: string[]; // source topic keys
  prerequisites: string[]; // group names
}

const Merged = z.object({
  topics: z.array(
    z.object({
      name: z.string(),
      summary: z.string(),
      members: z.array(z.string()).describe("ids of the input items this topic covers, e.g. ['T1','T9']"),
      prerequisites: z.array(z.string()).describe("names of OTHER topics in your output that must be understood first"),
    }),
  ),
});

export interface MergeContext {
  /** Legend for the source codes in item labels. */
  legend: string;
  /** Current topic names to reuse verbatim when a group is the same topic. */
  anchors: string[];
}

const CATCH_ALL = /^(additional|other|misc|miscellaneous|general|remaining|various|assorted|extra)\b|\b(topics|misc)$/i;
/** More source topics than this in one group = an umbrella, not one topic (the largest real group is ~8). */
const MAX_GROUP_ITEMS = 12;
let catchAllRejected = 0;

async function mergeOnce(items: { id: string; label: string; summary: string; members: string[] }[], label: string, ctx: MergeContext): Promise<Group[]> {
  const listing = items.map((it) => `${it.id} ${it.label}: ${it.summary}`).join("\n");
  const { data } = await buildJson(label, {
      schema: Merged,
      schemaName: "course_topics",
      reasoningEffort: "low",
      system:
        "You build a course topic map from per-source topics (ids like T1; the code in brackets says which source(s) it came from: " +
        `L = lecture transcript, S = slide deck, ${ctx.legend.includes("U1 =") ? "U = tutorial sheet, " : ""}N = student notes, P = paper abstracts). Group items that are the SAME topic taught in ` +
        "DIFFERENT sources into one canonical topic with a textbook-style name (e.g. word2vec in a slide deck and in the notes). Items from " +
        "the same source are different topics: keep them separate unless they are near-duplicates. Never fold distinct topics into a broad " +
        "umbrella (e.g. keep Quantization separate from Fine-tuning, RNNs separate from Transformers). " +
        (ctx.anchors.length ? `When a group is the same topic as one of these EXISTING names, use that exact name: ${ctx.anchors.join(" | ")}. ` : "") +
        "EVERY input id must appear in exactly one topic's members: never drop an item. For each topic, list prerequisites: names of other " +
        "topics in your output a student must understand first (e.g. RAG needs Embeddings). No cycles; [] when none.",
      user: `Sources: ${ctx.legend}\n\n${listing}`,
  });
  const byId = new Map(items.map((it) => [it.id, it]));
  const claimed = new Set<string>();
  const groups: Group[] = [];
  for (const t of data.topics) {
    const mine = t.members.map((x) => x.trim().toUpperCase()).filter((x) => byId.has(x) && !claimed.has(x));
    if (!mine.length) continue;
    // Catch-all guard: a weak model can dump everything it couldn't place into "Additional topics". Such a
    // group is not a topic: leave its items unclaimed so they are kept as their own topics below.
    if (CATCH_ALL.test(clean(t.name)) || mine.length > MAX_GROUP_ITEMS) {
      console.log(`  ${label}: rejected catch-all group "${clean(t.name)}" (${mine.length} items); its items stay separate`);
      catchAllRejected++;
      continue;
    }
    mine.forEach((x) => claimed.add(x));
    groups.push({ name: clean(t.name), summary: clean(t.summary), members: mine.flatMap((x) => byId.get(x)!.members), prerequisites: t.prerequisites.map(clean) });
  }
  const dropped = items.filter((it) => !claimed.has(it.id));
  if (dropped.length) console.log(`  ${label}: model left out ${dropped.map((d) => d.id).join(", ")}; kept as their own topics`);
  for (const it of dropped) groups.push({ name: it.label.replace(/^\([^)]*\)\s*/, ""), summary: it.summary, members: it.members, prerequisites: [] });
  return groups;
}

export async function mergeTopics(lts: LectureTopic[], ctx: MergeContext, codeOf: (unitKey: string) => string = (k) => k): Promise<Group[]> {
  const asItems = (gs: { name: string; summary: string; members: string[] }[], summaryChars: number) =>
    gs.map((g, i) => {
      const codes = [...new Set(g.members.map((k) => codeOf(lts.find((t) => t.key === k)!.source)))];
      return { id: `T${i + 1}`, label: `(${codes.join(",")}) ${g.name}`, summary: g.summary.slice(0, summaryChars), members: g.members };
    });
  const sizeOf = (its: { label: string; summary: string }[]) => its.reduce((a, it) => a + it.label.length + it.summary.length + 8, 0);

  let groups: { name: string; summary: string; members: string[]; prerequisites?: string[] }[] = lts.map((t) => ({ name: t.name, summary: t.summary, members: [t.key] }));
  for (let round = 1; ; round++) {
    let items = asItems(groups, 160);
    if (sizeOf(items) <= MERGE_BUDGET_CHARS) {
      const before = catchAllRejected;
      const out = await mergeOnce(items, round === 1 ? "merge" : "merge final", ctx);
      if (catchAllRejected === before) return out;
      // A catch-all was rejected: its items came back ungrouped. One more (guarded) pass over the result.
      return mergeOnce(asItems(out, 160), "merge pass 2", ctx);
    }
    if (round > 1 && sizeOf(asItems(groups, 90)) <= MERGE_BUDGET_CHARS * 1.3) {
      items = asItems(groups, 90); // close enough after batching: one final call with shorter summaries
      return mergeOnce(items, "merge final", ctx);
    }

    // Too long for one call: merge batches of neighbouring items, then go again on the result.
    const batches: (typeof items)[] = [];
    let cur: typeof items = [];
    let curSize = 0;
    for (const it of items) {
      const s = it.label.length + it.summary.length + 8;
      if (cur.length && curSize + s > MERGE_BUDGET_CHARS) {
        batches.push(cur);
        cur = [];
        curSize = 0;
      }
      cur.push(it);
      curSize += s;
    }
    if (cur.length) batches.push(cur);
    const next: Group[] = [];
    for (const [i, b] of batches.entries()) next.push(...(await mergeOnce(b, `merge round ${round} batch ${i + 1}/${batches.length}`, ctx)));
    if (next.length >= groups.length) {
      console.log(`  merge: no further grouping possible (${next.length} topics); stopping`);
      return next;
    }
    groups = next;
  }
}

// ---------- ingest ----------

async function ingest(opts: { topics: boolean; images: boolean; dryRun: boolean }) {
  const m = MATERIAL;
  const dir = path.join("data", "courses", m.dir);
  stepFile = path.join(dir, ".cache", "topics.json");
  steps = JSON.parse(await readFile(stepFile, "utf8").catch(() => "{}"));
  stepHits = 0;
  if (!opts.dryRun && opts.topics) console.log(`  topic model: ${BUILD_MODEL()} (BUILD_MODEL, default Gemini Flash); ${Object.keys(steps).length} cached step(s) in ${stepFile}`);
  const loaded = await loadMaterial(await loadManifest());
  const sources = loaded.map((l) => l.source);
  const textChunks = loaded.flatMap((l) => l.chunks);
  const images = loaded.flatMap((l) => l.images);
  const count = (k: SourceKind) => sources.filter((s) => s.kind === k).length;
  console.log(
    `${m.title}: ${count("transcript")} transcript(s), ${count("slides")} slide deck(s), ${count("tutorial")} tutorial sheet(s), ${count("notes")} note(s), ${count("textbook")} textbook section(s), ${count("paper")} paper(s); ` +
      `${textChunks.length} text chunks; ${images.length} figure(s)`,
  );
  if (opts.dryRun) {
    for (const s of sources) {
      const cs = textChunks.filter((c) => c.source === s.key);
      const extra = s.kind === "paper" ? ` (abstract ${cs.find((c) => c.kind === "abstract")!.text.split(/\s+/).length} words + ${cs.length - 1} body chunks)` : "";
      const figs = images.filter((i) => i.source === s.key).length;
      console.log(`  ${s.key.padEnd(44)} ${String(cs.length).padStart(4)} chunks${extra}${figs ? `, ${figs} figures` : ""}  cite: "${cs[0] ? citeLabel(cs[0]) : "-"}"`);
    }
    for (const s of sources.filter((x) => x.kind === "paper")) console.log(`\n  ${s.title} abstract: ${textChunks.find((c) => c.source === s.key)!.text.slice(0, 220)}…`);
    return;
  }
  if (!textChunks.length) {
    console.log(`  nothing to ingest: add material under ${dir}/ (transcripts/, slides/, tutorials/, notes/, papers/)`);
    return;
  }

  // Figures: caption chunks sit right after their note's text chunks.
  const figures = opts.images ? await captionFigures(images, sources, log) : [];
  const chunks: Chunk[] = [];
  for (const s of sources) chunks.push(...textChunks.filter((c) => c.source === s.key), ...figures.filter((c) => c.source === s.key));

  const units = buildUnits(sources, chunks);

  let topics: MaterialTopic[] = m.meta.topics;
  const chunkTopics = new Map<string, string[]>();
  if (opts.topics) {
    const lts: LectureTopic[] = [];
    for (const u of units) {
      const ts = await unitTopics(u);
      for (const t of ts) lts.push({ ...t, key: `${u.code}#${lts.length}`, source: u.key });
      const covered = new Set(ts.flatMap((t) => t.chunks)).size;
      console.log(`  ${u.code} ${u.label.slice(0, 50)} (${covered}/${u.chunks.length} chunks): ${ts.map((t) => t.name).join(" | ")}`);
    }

    // c. coverage check (model-assigned, before neighbour inheritance)
    const unitChunks = units.flatMap((u) => u.chunks);
    const assigned = new Set(lts.flatMap((t) => t.chunks));
    const coverage = assigned.size / unitChunks.length;
    console.log(`  model-assigned coverage: ${assigned.size}/${unitChunks.length} (${Math.round(coverage * 100)}%)`);
    if (coverage < MIN_COVERAGE) throw new Error(`Only ${Math.round(coverage * 100)}% of chunks were assigned to a topic (need ${MIN_COVERAGE * 100}%). Re-run.`);

    const codeOf = new Map(units.map((u) => [u.key, u.code]));
    const legend = units.map((u) => `${u.code} = ${u.label.slice(0, 70)}`).join("; ");
    const groups = await mergeTopics(lts, { legend, anchors: m.meta.topics.map((t) => t.name) }, (k) => codeOf.get(k) ?? k);
    const seen = new Map<string, number>();
    for (const g of groups) {
      const n = (seen.get(norm(g.name)) ?? 0) + 1;
      seen.set(norm(g.name), n);
      if (n > 1) g.name = `${g.name} (${n})`;
    }
    const nameToId = new Map(groups.map((g) => [norm(g.name), slug(g.name)]));
    for (const g of groups)
      for (const key of g.members)
        for (const cid of lts.find((t) => t.key === key)!.chunks) chunkTopics.set(cid, [...new Set([...(chunkTopics.get(cid) ?? []), g.name])]);

    topics = groups.map((g) => ({
      id: slug(g.name),
      name: g.name,
      summary: g.summary,
      lectures: [],
      sources: [],
      prerequisites: [...new Set(g.prerequisites.map((p) => nameToId.get(norm(p))).filter((x): x is string => !!x && x !== slug(g.name)))],
      chunkCount: 0,
    }));
    for (const u of units) {
      if (!lts.some((t) => t.source === u.key)) throw new Error(`${u.label} has no topic.`);
    }
  }

  // Unassigned chunks inherit from the nearest assigned chunk of the same source.
  for (const c of chunks) {
    if (c.kind === "paper" || chunkTopics.get(c.id)?.length) continue;
    const idx = chunks.indexOf(c);
    const near = chunks
      .filter((x) => x.source === c.source && x.kind !== "paper" && chunkTopics.get(x.id)?.length)
      .sort((a, b) => Math.abs(chunks.indexOf(a) - idx) - Math.abs(chunks.indexOf(b) - idx))[0];
    chunkTopics.set(c.id, near ? chunkTopics.get(near.id)! : []);
  }
  // Paper body chunks inherit their abstract's topics.
  for (const c of chunks) if (c.kind === "paper") chunkTopics.set(c.id, chunkTopics.get(`${c.source}-abs`) ?? []);

  if (opts.topics) {
    for (const t of topics) {
      const tagged = chunks.filter((c) => c.kind !== "paper" && chunkTopics.get(c.id)?.includes(t.name));
      t.lectures = [...new Set(tagged.map((c) => c.lecture).filter((n): n is number => n !== null))].sort((a, b) => a - b);
      t.sources = [...new Set(tagged.map((c) => c.source))];
      t.chunkCount = tagged.filter((c) => c.kind !== "abstract").length;
    }
    const lost = m.meta.topics.map((t) => t.name).filter((n) => !topics.some((t) => t.name === n));
    if (lost.length) console.log(`  NOTE: these previous topic names are gone (twin entries keyed by them won't match): ${lost.join(" | ")}`);
  }

  if (opts.topics) console.log(`  topic steps reused from cache: ${stepHits}`);

  // Index
  await recreateCollection(m.collection);
  await upsertTexts(m.collection, toPoints(chunks, 1, (id) => chunkTopics.get(id) ?? []));
  console.log(`  upserted ${chunks.length} chunks into ${m.collection}`);

  const srcMeta = sources.map((s) => sourceEntry(s, chunks));
  const meta: MaterialMeta = {
    builtAt: new Date().toISOString(),
    ...(usedModels.size ? { models: Object.fromEntries(usedModels) } : {}),
    topics,
  };
  const out = path.join("src", "lib", "rag", "generated", `${m.dir}.json`);
  await writeFile(out, JSON.stringify(meta, null, 2) + "\n");
  await updateManifest((cur) => ({ sources: srcMeta, tags: cur.tags }));
  const untagged = chunks.filter((c) => !chunkTopics.get(c.id)?.length).length;
  console.log(`  wrote ${out}: ${topics.length} topics; chunks without a topic: ${untagged}`);
  if (usedModels.size) console.log(`  topic steps by model: ${[...usedModels].map(([mm, n]) => `${mm} ×${n}`).join(", ")}`);
  for (const s of srcMeta) console.log(`    ${s.key}: ${s.title}, ${s.chunks} chunks${s.figures ? `, ${s.figures} figures` : ""}`);
  const codeOfSource = (k: string) => (k.startsWith("L") ? k : k.split("-")[0]);
  for (const t of topics)
    console.log(`    - ${t.name} (${t.sources.map(codeOfSource).join(",")}; ${t.chunkCount} chunks)${t.prerequisites.length ? ` <- ${t.prerequisites.join(", ")}` : ""}`);
}

/** Add or refresh the textbook sections only: the rest of the collection, the topic map and existing tags are untouched. */
async function ingestTextbook(dryRun: boolean) {
  for (const s of TEXTBOOK.sections) {
    const ref = { kind: "textbook", file: TEXTBOOK.file, key: s.key, title: s.title, pages: s.pages } as const;
    const pages = s.pages.map((r) => r.join("-")).join(", ");
    if (dryRun) {
      const { chunks } = await loadSource(ref);
      console.log(`${s.title} (PDF pp. ${pages}; ${s.chapters.join(", ")}): ${chunks.length} chunks, e.g. "${citeLabel(chunks[0]!)}"`);
      continue;
    }
    console.log(`${s.title} (PDF pp. ${pages})`);
    const { manifest } = await indexSource(ref, s.chapters, log);
    console.log(`  done: ${manifest.sources.find((x) => x.key === s.key)!.chunks} chunks`);
  }
}

// Run only when executed directly (eval scripts import mergeTopics).
if (/ingest-course/.test(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  if (args.includes("--textbook")) await ingestTextbook(args.includes("--dry-run"));
  else await ingest({ topics: !args.includes("--no-topics"), images: !args.includes("--no-images"), dryRun: args.includes("--dry-run") });
}
