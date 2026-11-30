// Re-ingest a course's material into Qdrant and re-derive its topic map.
//
//   npm run ingest              (all courses in src/lib/rag/courses.ts)
//   npm run ingest -- llm       (one course)
//   npm run ingest -- llm --no-topics   (re-index only, keep the current topic map)
//
// 1. Reads data/courses/<dir>/transcripts/*.txt and slides/*.pdf, chunks them.
// 2. Topics, from ALL lectures (gpt-oss-120b):
//    a. one call per lecture: its topics + which chunks teach each (a second
//       small call assigns any chunks the first one skipped);
//    b. merge: the model only GROUPS lecture topics (by short ids T1, T2…) and
//       names prerequisite links. Code guarantees every lecture topic survives
//       (unclaimed ones become their own topic), so no lecture can vanish.
//       Merged in batches if the list is too long for the free-tier token limit.
//    c. fails loudly if a lecture ends up with no topic or <90% of chunks were
//       assigned by the model (the rest inherit from neighbouring chunks).
// 3. Recreates the Qdrant collection and upserts every chunk (hybrid: dense
//    MiniLM + BM25, embedded by Qdrant Cloud Inference), tagged with its topics.
// 4. Writes src/lib/rag/generated/<dir>.json (lecture list + topic map, no transcript text).

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { extractJson } from "../src/lib/llm";
import { MATERIAL, type MaterialMeta, type MaterialTopic } from "../src/lib/rag/courses";
import { citeLabel, loadMaterial, type Chunk, type Lecture } from "../src/lib/rag/material";
import { recreateCollection, upsertTexts } from "../src/lib/rag/qdrant";

process.env.LLM_NO_FALLBACK = "1"; // topic quality: 120b only, we wait out rate limits instead
const MIN_COVERAGE = 0.9;
const MERGE_BUDGET_CHARS = 9000; // ~2.3k tokens of listing per merge call
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
const norm = (s: string) => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function patient<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= 5) throw err;
      console.log(`  ${label}: ${err instanceof Error ? err.message.slice(0, 80) : "failed"}; waiting 25s (rate limit)…`);
      await sleep(25_000);
    }
  }
}

// ---------- a. per-lecture topics ----------

export interface LectureTopic {
  key: string; // "T7"
  lecture: number;
  name: string;
  summary: string;
  chunks: string[];
}

const LectureTopics = z.object({
  topics: z.array(z.object({ name: z.string(), summary: z.string(), chunks: z.array(z.string()) })),
});
const Assign = z.object({ assignments: z.array(z.object({ chunk: z.string(), topic: z.number().int() })) });

const outlineOf = (cs: Chunk[]) =>
  cs.map((c) => `${c.id}${c.section ? ` [${c.section}]` : ""}: ${c.text.split(/\s+/).slice(0, 28).join(" ")}…`).join("\n");

async function lectureTopics(lec: Lecture, chunks: Chunk[]) {
  const ids = new Set(chunks.map((c) => c.id));
  const { data } = await patient(`lecture ${lec.n}`, () =>
    extractJson({
      schema: LectureTopics,
      schemaName: "lecture_topics",
      reasoningEffort: "low",
      system:
        "You map one university lecture (an 'Intro to LLMs' course; speech-to-text transcript, may have typos) to the topics it teaches. " +
        `Return about ${Math.min(6, Math.max(3, Math.round(chunks.length / 9)))} topics (the lecture's main subjects a student would ask about), ` +
        "each a short textbook-style name (e.g. 'Quantization', 'Function calling'), a one-sentence summary, " +
        "and the ids of the chunks that teach it. EVERY chunk id must appear under at least one topic.",
      user: `Lecture ${lec.n}: ${lec.title}\n\n${outlineOf(chunks)}`,
    }),
  );
  const topics = data.topics
    .map((t) => ({ name: clean(t.name), summary: clean(t.summary), chunks: t.chunks.filter((c) => ids.has(c)) }))
    .filter((t) => t.name);
  if (!topics.length) throw new Error(`Lecture ${lec.n}: the model returned no topics.`);

  // Second pass: assign chunks the first call skipped (small call: only those chunks).
  const missing = chunks.filter((c) => !topics.some((t) => t.chunks.includes(c.id)));
  if (missing.length) {
    const { data: a } = await patient(`lecture ${lec.n} assign`, () =>
      extractJson({
        schema: Assign,
        schemaName: "assign_chunks",
        reasoningEffort: "low",
        system: "Assign each lecture chunk to the best-fitting topic number. Every chunk gets exactly one topic.",
        user: `Topics:\n${topics.map((t, i) => `${i + 1}. ${t.name}: ${t.summary}`).join("\n")}\n\nChunks:\n${outlineOf(missing)}`,
      }),
    );
    for (const x of a.assignments) {
      const t = topics[x.topic - 1];
      if (t && ids.has(x.chunk) && !t.chunks.includes(x.chunk)) t.chunks.push(x.chunk);
    }
  }
  return topics;
}

// ---------- b. merge (grouping by id; survival enforced in code) ----------

interface Group {
  name: string;
  summary: string;
  members: string[]; // lecture topic keys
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

async function mergeOnce(items: { id: string; label: string; summary: string; members: string[] }[], label: string): Promise<Group[]> {
  const listing = items.map((it) => `${it.id} ${it.label}: ${it.summary}`).join("\n");
  const { data } = await patient(label, () =>
    extractJson({
      schema: Merged,
      schemaName: "course_topics",
      reasoningEffort: "medium",
      system:
        "You build a course topic map from per-lecture topics (ids like T1; '(L2)' = lecture 2). Group items that are the SAME topic " +
        "taught in DIFFERENT lectures into one canonical topic with a textbook-style name (e.g. embeddings in L1 and L4). Items from the same " +
        "lecture are different topics: keep them separate unless they are near-duplicates. Never fold distinct topics into a broad umbrella " +
        "(e.g. keep Quantization separate from Fine-tuning). " +
        "EVERY input id must appear in exactly one topic's members: never drop an item. For each topic, list prerequisites: names of other " +
        "topics in your output a student must understand first (e.g. RAG needs Embeddings). No cycles; [] when none.",
      user: listing,
    }),
  );
  const byId = new Map(items.map((it) => [it.id, it]));
  const claimed = new Set<string>();
  const groups: Group[] = [];
  for (const t of data.topics) {
    const mine = t.members.map((x) => x.trim().toUpperCase()).filter((x) => byId.has(x) && !claimed.has(x));
    if (!mine.length) continue;
    mine.forEach((x) => claimed.add(x));
    groups.push({ name: clean(t.name), summary: clean(t.summary), members: mine.flatMap((x) => byId.get(x)!.members), prerequisites: t.prerequisites.map(clean) });
  }
  // Any item the model left out survives as its own topic.
  const dropped = items.filter((it) => !claimed.has(it.id));
  if (dropped.length) console.log(`  ${label}: model left out ${dropped.map((d) => d.id).join(", ")}; kept as their own topics`);
  for (const it of dropped) groups.push({ name: it.label.replace(/^\(L[\d,]+\)\s*/, ""), summary: it.summary, members: it.members, prerequisites: [] });
  return groups;
}

export async function mergeTopics(lts: LectureTopic[]): Promise<Group[]> {
  const asItems = (gs: { name: string; summary: string; members: string[] }[]) =>
    gs.map((g, i) => {
      const lecs = [...new Set(g.members.map((k) => lts.find((t) => t.key === k)!.lecture))].sort((a, b) => a - b);
      return { id: `T${i + 1}`, label: `(L${lecs.join(",")}) ${g.name}`, summary: g.summary.slice(0, 160), members: g.members };
    });
  const items = asItems(lts.map((t) => ({ name: t.name, summary: t.summary, members: [t.key] })));
  const size = items.reduce((a, it) => a + it.label.length + it.summary.length + 8, 0);
  if (size <= MERGE_BUDGET_CHARS) return mergeOnce(items, "merge");

  // Too long for one call: merge each batch of lectures, then merge the results.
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
  const partial: Group[] = [];
  for (const [i, b] of batches.entries()) partial.push(...(await mergeOnce(b, `merge batch ${i + 1}/${batches.length}`)));
  return mergeOnce(asItems(partial), "merge final");
}

// ---------- ingest ----------

async function ingest(courseId: string, withTopics: boolean) {
  const m = MATERIAL[courseId]!;
  const dir = path.join("data", "courses", m.dir);
  const { lectures, chunks } = await loadMaterial(dir);
  console.log(`${courseId}: ${lectures.length} lecture(s), ${chunks.length} chunks`);
  if (!chunks.length) return console.log("  nothing to ingest");

  let topics: MaterialTopic[] = m.meta.topics;
  const chunkTopics = new Map<string, string[]>();
  if (withTopics) {
    const lts: LectureTopic[] = [];
    for (const lec of lectures) {
      const lc = chunks.filter((c) => c.lecture === lec.n);
      const ts = await lectureTopics(lec, lc);
      for (const t of ts) lts.push({ ...t, key: `L${lec.n}#${lts.length}`, lecture: lec.n });
      const covered = new Set(ts.flatMap((t) => t.chunks)).size;
      console.log(`  L${lec.n} (${covered}/${lc.length} chunks): ${ts.map((t) => t.name).join(" | ")}`);
    }

    // c. coverage check (model-assigned, before neighbour inheritance)
    const assigned = new Set(lts.flatMap((t) => t.chunks));
    const coverage = assigned.size / chunks.length;
    console.log(`  model-assigned coverage: ${assigned.size}/${chunks.length} (${Math.round(coverage * 100)}%)`);
    if (coverage < MIN_COVERAGE) throw new Error(`Only ${Math.round(coverage * 100)}% of chunks were assigned to a topic (need ${MIN_COVERAGE * 100}%). Re-run.`);

    const groups = await mergeTopics(lts);
    // Unique names (two groups could get the same name).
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

    topics = groups.map((g) => {
      const tagged = chunks.filter((c) => chunkTopics.get(c.id)?.includes(g.name));
      const memberLectures = g.members.map((k) => lts.find((t) => t.key === k)!.lecture);
      return {
        id: slug(g.name),
        name: g.name,
        summary: g.summary,
        lectures: [...new Set([...memberLectures, ...tagged.map((c) => c.lecture)])].sort((a, b) => a - b),
        prerequisites: [...new Set(g.prerequisites.map((p) => nameToId.get(norm(p))).filter((x): x is string => !!x && x !== slug(g.name)))],
        chunkCount: tagged.length,
      };
    });

    for (const lec of lectures) {
      if (!topics.some((t) => t.lectures.includes(lec.n))) throw new Error(`Lecture ${lec.n} has no topic in the merged map.`);
    }
  }

  // Remaining unassigned chunks inherit from the nearest assigned chunk in the same lecture.
  for (const c of chunks) {
    if (chunkTopics.get(c.id)?.length) continue;
    const same = chunks.filter((x) => x.lecture === c.lecture && chunkTopics.get(x.id)?.length);
    const idx = chunks.indexOf(c);
    const near = same.sort((a, b) => Math.abs(chunks.indexOf(a) - idx) - Math.abs(chunks.indexOf(b) - idx))[0];
    chunkTopics.set(c.id, near ? chunkTopics.get(near.id)! : []);
  }
  if (withTopics) {
    for (const t of topics) t.chunkCount = chunks.filter((c) => chunkTopics.get(c.id)?.includes(t.name)).length;
  }

  // Index
  await recreateCollection(m.collection);
  await upsertTexts(
    m.collection,
    chunks.map((c, i) => ({
      id: i + 1,
      // Heading helps both BM25 and the dense model place the chunk.
      text: `${c.lectureTitle}${c.section ? ` - ${c.section}` : ""}\n${c.text}`,
      payload: { ...c, cite: citeLabel(c), topics: chunkTopics.get(c.id) ?? [] },
    })),
  );
  console.log(`  upserted ${chunks.length} chunks into ${m.collection}`);

  const meta: MaterialMeta = {
    builtAt: new Date().toISOString(),
    lectures: lectures.map((l) => ({
      n: l.n,
      date: l.date,
      title: l.title,
      chunks: chunks.filter((c) => c.lecture === l.n).length,
      slides: chunks.some((c) => c.lecture === l.n && c.kind === "slides"),
    })),
    topics,
  };
  const out = path.join("src", "lib", "rag", "generated", `${m.dir}.json`);
  await writeFile(out, JSON.stringify(meta, null, 2) + "\n");
  const untagged = chunks.filter((c) => !chunkTopics.get(c.id)?.length).length;
  console.log(`  wrote ${out}: ${topics.length} topics; chunks without a topic: ${untagged}`);
  for (const l of meta.lectures) console.log(`    Lecture ${l.n}: ${l.title}${l.date ? ` (${l.date})` : ""}, ${l.chunks} chunks`);
  for (const t of topics) console.log(`    - ${t.name} (L${t.lectures.join(",")}; ${t.chunkCount} chunks)${t.prerequisites.length ? ` <- ${t.prerequisites.join(", ")}` : ""}`);
}

// Run only when executed directly (eval scripts import mergeTopics).
if (/ingest-course/.test(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  const ids = args.filter((a) => !a.startsWith("--"));
  for (const id of ids.length ? ids : Object.keys(MATERIAL)) {
    if (!MATERIAL[id]) throw new Error(`Unknown course "${id}". Known: ${Object.keys(MATERIAL).join(", ")}`);
    await ingest(id, !args.includes("--no-topics"));
  }
}
