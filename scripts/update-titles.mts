// Push transcript titles (the "Title:" header line) into Qdrant payloads and the topic map,
// without re-embedding, LLM calls or topic re-derivation.
//
//   npm run titles              (all courses)
//   npm run titles -- llm
//
// Updates `title` + `cite` on every transcript chunk whose title changed, and meta.lectures[].title
// in src/lib/rag/generated/<dir>.json. (The embedded text keeps the old heading; titles only change labels.)

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MATERIAL, type MaterialMeta } from "../src/lib/rag/courses";
import { citeLabel, parseTranscript, type ChunkKind } from "../src/lib/rag/material";
import { scrollAll, setPayload } from "../src/lib/rag/qdrant";

async function run(courseId: string) {
  const m = MATERIAL[courseId]!;
  const dir = path.join("data", "courses", m.dir, "transcripts");
  const titles = new Map<number, { title: string; date: string | null }>();
  for (const f of (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".txt") && !/sample/i.test(f))) {
    const { lecture } = parseTranscript(await readFile(path.join(dir, f), "utf8"), f);
    titles.set(lecture.lecture, { title: lecture.title, date: lecture.date });
  }
  console.log(`${courseId}: ${[...titles].map(([n, t]) => `L${n} "${t.title}"`).join(", ")}`);

  type P = { kind: ChunkKind; lecture: number | null; title: string; page: number | null };
  const points = await scrollAll<P>(m.collection, courseId, ["kind", "lecture", "title", "page"]);
  let updated = 0;
  for (const [n, t] of titles) {
    const ids = points.filter((p) => p.payload.kind === "transcript" && p.payload.lecture === n && p.payload.title !== t.title).map((p) => p.id);
    await setPayload(m.collection, ids, { title: t.title, cite: citeLabel({ kind: "transcript", lecture: n, title: t.title, page: null }) });
    updated += ids.length;
  }
  console.log(`  Qdrant: ${updated} of ${points.length} points updated`);

  const file = path.join("src", "lib", "rag", "generated", `${m.dir}.json`);
  const meta = JSON.parse(await readFile(file, "utf8")) as MaterialMeta;
  for (const l of meta.lectures) {
    const t = titles.get(l.n);
    if (t) Object.assign(l, { title: t.title, date: l.date ?? t.date });
  }
  for (const s of meta.sources ?? []) if (s.kind === "transcript" && s.lecture !== null && titles.has(s.lecture)) s.title = titles.get(s.lecture)!.title;
  await writeFile(file, JSON.stringify(meta, null, 2) + "\n");
  console.log(`  ${file}: ${meta.lectures.map((l) => `Lecture ${l.n}: ${l.title}`).join(" | ")}`);
}

const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
for (const id of ids.length ? ids : Object.keys(MATERIAL)) {
  if (!MATERIAL[id]) throw new Error(`Unknown course "${id}"`);
  await run(id);
}
