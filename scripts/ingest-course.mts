// Re-ingest a course's material into Qdrant and re-derive its topic map.
//
//   npm run ingest              (all courses in src/lib/rag/courses.ts)
//   npm run ingest -- llm       (one course)
//   npm run ingest -- llm --no-topics   (re-index only, keep the current topic map)
//
// 1. Reads data/courses/<dir>/transcripts/*.txt and slides/*.pdf, chunks them.
// 2. Derives topics from ALL lectures together (gpt-oss-120b): one outline call
//    per lecture, then one merge call that names canonical topics and their
//    prerequisite edges (the lite knowledge graph).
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);

async function patient<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= 4) throw err;
      console.log(`  ${label}: ${err instanceof Error ? err.message.slice(0, 80) : "failed"}; waiting 20s (rate limit)…`);
      await sleep(20_000);
    }
  }
}

const LectureTopics = z.object({
  topics: z.array(z.object({ name: z.string(), summary: z.string(), chunks: z.array(z.string()) })),
});

async function lectureTopics(lec: Lecture, chunks: Chunk[]) {
  const outline = chunks
    .map((c) => `${c.id}${c.section ? ` [${c.section}]` : ""}: ${c.text.split(/\s+/).slice(0, 28).join(" ")}…`)
    .join("\n");
  const { data } = await patient(`lecture ${lec.n}`, () =>
    extractJson({
      schema: LectureTopics,
      schemaName: "lecture_topics",
      reasoningEffort: "low",
      system:
        "You map a university lecture (an 'Intro to LLMs' course; speech-to-text transcript, may have typos) to the topics it teaches. " +
        "Return 3-8 topics, each a short textbook-style name (e.g. 'Embedding-based retrieval', 'BM25 and TF-IDF'), a one-sentence summary, " +
        "and the ids of the chunks that teach it (every chunk id should appear under at least one topic; skip pure admin/chit-chat chunks).",
      user: `Lecture ${lec.n}: ${lec.title}\n\n${outline}`,
    }),
  );
  return data.topics;
}

const Merged = z.object({
  topics: z.array(
    z.object({
      name: z.string(),
      summary: z.string(),
      merges: z.array(z.string()).describe("keys like 'L1:Topic name' of the lecture topics this covers"),
      prerequisites: z.array(z.string()).describe("names of OTHER topics in this list a student must understand first"),
    }),
  ),
});

async function mergeTopics(perLecture: { n: number; topics: { name: string; summary: string }[] }[]) {
  const listing = perLecture.flatMap((l) => l.topics.map((t) => `L${l.n}:${t.name} - ${t.summary}`)).join("\n");
  const { data } = await patient("merge", () =>
    extractJson({
      schema: Merged,
      schemaName: "course_topics",
      reasoningEffort: "medium",
      system:
        "You build the topic map for a course from per-lecture topic lists. Merge duplicates across lectures into one canonical topic " +
        "(keep 6-15 topics overall, textbook-style names). For each, list the lecture-topic keys it merges (exactly as given) and its " +
        "prerequisites: other topics IN YOUR LIST that must be understood first (e.g. Attention needs Embeddings). No cycles. Use [] when none.",
      user: listing,
    }),
  );
  return data.topics;
}

async function ingest(courseId: string, withTopics: boolean) {
  const m = MATERIAL[courseId]!;
  const dir = path.join("data", "courses", m.dir);
  const { lectures, chunks } = await loadMaterial(dir);
  console.log(`${courseId}: ${lectures.length} lecture(s), ${chunks.length} chunks`);
  if (!chunks.length) return console.log("  nothing to ingest");

  // Topics
  let topics: MaterialTopic[] = m.meta.topics;
  const chunkTopics = new Map<string, string[]>();
  if (withTopics) {
    const perLecture: { n: number; topics: { name: string; summary: string; chunks: string[] }[] }[] = [];
    for (const lec of lectures) {
      const lc = chunks.filter((c) => c.lecture === lec.n);
      perLecture.push({ n: lec.n, topics: await lectureTopics(lec, lc) });
      console.log(`  L${lec.n}: ${perLecture.at(-1)!.topics.map((t) => t.name).join(" | ")}`);
    }
    const merged = (await mergeTopics(perLecture)).map((t) => ({ ...t, name: clean(t.name), summary: clean(t.summary), prerequisites: t.prerequisites.map(clean) }));
    const nameToId = new Map(merged.map((t) => [t.name.toLowerCase(), slug(t.name)]));
    for (const t of merged) {
      for (const key of t.merges) {
        const [, n, name] = /^L(\d+):(.*)$/.exec(key.trim()) ?? [];
        const src = perLecture.find((l) => l.n === Number(n))?.topics.find((x) => x.name.trim() === name?.trim());
        for (const cid of src?.chunks ?? []) chunkTopics.set(cid, [...new Set([...(chunkTopics.get(cid) ?? []), t.name])]);
      }
    }
    topics = merged.map((t) => {
      const tagged = chunks.filter((c) => chunkTopics.get(c.id)?.includes(t.name));
      return {
        id: slug(t.name),
        name: t.name,
        summary: t.summary,
        lectures: [...new Set(tagged.map((c) => c.lecture))].sort((a, b) => a - b),
        prerequisites: t.prerequisites.map((p) => nameToId.get(p.toLowerCase())).filter((x): x is string => !!x && x !== slug(t.name)),
        chunkCount: tagged.length,
      };
    });
  }
  // Untagged chunks inherit the previous chunk's topics (same stretch of the lecture).
  let prev: string[] = [];
  for (const c of chunks) {
    const t = chunkTopics.get(c.id);
    if (t?.length) prev = t;
    else chunkTopics.set(c.id, prev);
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
  console.log(`  wrote ${out}: ${topics.length} topics`);
  for (const t of topics) console.log(`    - ${t.name} (L${t.lectures.join(",")}; ${t.chunkCount} chunks)${t.prerequisites.length ? ` <- ${t.prerequisites.join(", ")}` : ""}`);
}

const args = process.argv.slice(2);
const ids = args.filter((a) => !a.startsWith("--"));
for (const id of ids.length ? ids : Object.keys(MATERIAL)) {
  if (!MATERIAL[id]) throw new Error(`Unknown course "${id}". Known: ${Object.keys(MATERIAL).join(", ")}`);
  await ingest(id, !args.includes("--no-topics"));
}
