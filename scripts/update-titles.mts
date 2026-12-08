// Push transcript titles (the "Title:" header line) into Qdrant payloads and the topic map,
// without re-embedding, LLM calls or topic re-derivation.
//
//   npm run titles
//
// Updates `title` + `cite` on every transcript chunk whose title changed, and its title in
// the resource manifest. (The embedded text keeps the old heading; titles only change labels.)

import { MATERIAL } from "../src/lib/rag/courses";
import { loadManifest, updateManifest } from "../src/lib/rag/manifest";
import { citeLabel, loadSource, type ChunkKind } from "../src/lib/rag/material";
import { scrollAll, setPayload } from "../src/lib/rag/qdrant";

const m = MATERIAL;
const titles = new Map<number, { title: string; date: string | null }>();
for (const s of (await loadManifest()).sources.filter((x) => x.kind === "transcript")) {
  const { source } = await loadSource(s);
  titles.set(source.lecture!, { title: source.title, date: source.date });
}
console.log(`Titles: ${[...titles].map(([n, t]) => `L${n} "${t.title}"`).join(", ")}`);

type P = { kind: ChunkKind; lecture: number | null; title: string; page: number | null };
const points = await scrollAll<P>(m.collection, ["kind", "lecture", "title", "page"]);
let updated = 0;
for (const [n, t] of titles) {
  const ids = points.filter((p) => p.payload.kind === "transcript" && p.payload.lecture === n && p.payload.title !== t.title).map((p) => p.id);
  await setPayload(m.collection, ids, { title: t.title, cite: citeLabel({ kind: "transcript", lecture: n, title: t.title, page: null }) });
  updated += ids.length;
}
console.log(`  Qdrant: ${updated} of ${points.length} points updated`);

const { sources } = await updateManifest((cur) => ({ ...cur, sources: cur.sources.map((s) => (s.lecture !== null && titles.has(s.lecture) ? { ...s, ...titles.get(s.lecture)! } : s)) }));
console.log(`  manifest: ${sources.filter((s) => s.lecture !== null).map((s) => `Lecture ${s.lecture}: ${s.title}`).join(" | ")}`);
