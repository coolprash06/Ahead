// Per-subject isolation check (no LLM calls).
//
//   npx tsx eval/isolation-check.mts                              offline: filter + guard + code scan
//   npx tsx --env-file=.env.local eval/isolation-check.mts --live  + Qdrant: every subject's search returns only its
//                                                                    own points, and another subject's filter returns none
//
// Exits 1 on any failure.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { MATERIAL } from "../src/lib/rag/courses";
import { courseFilter, DENSE_MODEL, onlyCourse, qdrant, SPARSE_MODEL } from "../src/lib/rag/qdrant";

let failed = 0;
let passed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
};
const ids = Object.keys(MATERIAL);

// 1. The filter always pins the subject.
for (const id of ids) {
  for (const detailed of [[], ["some-paper"]]) {
    const f = courseFilter(id, detailed);
    check(f.must.length === 1 && f.must[0]!.key === "course" && f.must[0]!.match.value === id, `courseFilter(${id}${detailed.length ? ", detailed paper" : ""}) requires course = ${id}`);
  }
}
let threw = false;
try {
  courseFilter("");
} catch {
  threw = true;
}
check(threw, "courseFilter refuses an empty course id");

// 2. The code-level guard drops anything from another subject (or untagged), whatever Qdrant returns.
const mixed = ids.flatMap((id, i) => [{ id: i * 10 + 1, payload: { course: id } }, { id: i * 10 + 2, payload: { course: id } }]).concat([{ id: 999, payload: {} as { course: string } }]);
for (const id of ids) {
  const kept = onlyCourse(id, mixed);
  check(kept.length === 2 && kept.every((h) => h.payload.course === id), `onlyCourse(${id}) keeps only ${id}'s hits (2 of ${mixed.length}, incl. one untagged)`);
}

// 3. Distinct collections and folders per subject.
const cols = Object.values(MATERIAL).map((m) => m.collection);
const dirs = Object.values(MATERIAL).map((m) => m.dir);
check(new Set(cols).size === cols.length, `each subject has its own collection (${cols.join(", ")})`);
check(new Set(dirs).size === dirs.length, `each subject has its own folder (${dirs.join(", ")})`);

// 4. Code scan: every search/scroll call site passes a course id (scrollAll(..., null) only in maintenance scripts).
async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!["node_modules", ".next", "generated", "out"].includes(e.name)) out.push(...(await files(p)));
    } else if (/\.(m?ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const MAINTENANCE = new Set(["scripts/tag-course.mts"]);
for (const f of [...(await files("src")), ...(await files("scripts"))]) {
  const rel = f.replace(/\\/g, "/");
  if (rel === "src/lib/rag/qdrant.ts") continue;
  const src = await readFile(f, "utf8");
  for (const m of src.matchAll(/\b(hybridSearch|scrollAll)(?:<[^>]*>)?\(([^,)]+),\s*([^,)]+)/g)) {
    const courseArg = m[3]!.trim();
    const ok = courseArg === "null" ? MAINTENANCE.has(rel) : courseArg !== "undefined" && courseArg !== '""';
    check(ok,`${rel}: ${m[1]}(…, ${courseArg}, …) passes a course id`);
  }
}

// 5. Live: the Qdrant filter itself (raw query, WITHOUT the code guard) never returns another subject's points.
if (process.argv.includes("--live")) {
  const exists = async (name: string) => qdrant("GET", `/collections/${name}`).then(() => true, () => false);
  const QUERY = "what is the main idea of this topic";
  const raw = (col: string, filter: unknown) =>
    qdrant<{ points: { id: number; payload: { course?: string } }[] }>("POST", `/collections/${col}/points/query`, {
      prefetch: [
        { query: { text: QUERY, model: DENSE_MODEL }, using: "dense", limit: 20, filter },
        { query: { text: QUERY, model: SPARSE_MODEL }, using: "bm25", limit: 20, filter },
      ],
      query: { fusion: "rrf" },
      filter,
      limit: 20,
      with_payload: ["course"],
    });
  for (const m of Object.values(MATERIAL)) {
    if (!(await exists(m.collection))) {
      console.log(`skip  ${m.courseId}: no collection yet`);
      continue;
    }
    const own = await raw(m.collection, courseFilter(m.courseId));
    check(own.points.length > 0 && own.points.every((p) => p.payload.course === m.courseId), `${m.courseId}: search returns ${own.points.length} hits, all course=${m.courseId}`);
    for (const other of ids.filter((x) => x !== m.courseId)) {
      const cross = await raw(m.collection, courseFilter(other));
      check(cross.points.length === 0, `${m.collection} searched as ${other}: ${cross.points.length} hits (must be 0)`);
    }
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
