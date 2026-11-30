// Tag every point of an existing subject collection with its course id (payload `course`) and add the
// keyword index, so the strict per-subject search filter works WITHOUT a re-ingest. No LLM, no re-embedding.
// A fresh `npm run ingest` already tags every point; this is for collections indexed before tagging existed.
//
//   npx tsx --env-file=.env.local scripts/tag-course.mts          (every subject that has a collection)
//   npx tsx --env-file=.env.local scripts/tag-course.mts llm

import { MATERIAL, resolveCourseId } from "../src/lib/rag/courses";
import { ensureIndexes, qdrant, scrollAll, setPayload } from "../src/lib/rag/qdrant";

async function exists(name: string) {
  return qdrant("GET", `/collections/${name}`).then(
    () => true,
    () => false,
  );
}

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
for (const arg of args.length ? args : Object.keys(MATERIAL)) {
  const id = resolveCourseId(arg);
  if (!id) throw new Error(`Unknown course "${arg}"`);
  const m = MATERIAL[id]!;
  if (!(await exists(m.collection))) {
    console.log(`${id}: no collection ${m.collection} yet (nothing ingested), skipped`);
    continue;
  }
  await ensureIndexes(m.collection);
  // Unfiltered on purpose: this script inspects the whole collection to find untagged / mis-tagged points.
  const pts = await scrollAll<{ course?: string }>(m.collection, null, ["course"]);
  const foreign = pts.filter((p) => p.payload.course && p.payload.course !== id);
  if (foreign.length) throw new Error(`${m.collection}: ${foreign.length} point(s) tagged with another course (${[...new Set(foreign.map((p) => p.payload.course))].join(", ")}). Re-ingest ${id}.`);
  const todo = pts.filter((p) => p.payload.course !== id).map((p) => p.id);
  for (let i = 0; i < todo.length; i += 256) await setPayload(m.collection, todo.slice(i, i + 256), { course: id });
  console.log(`${id}: ${m.collection} has ${pts.length} points; tagged ${todo.length} with course="${id}" (index on course/kind/paper ensured)`);
}
