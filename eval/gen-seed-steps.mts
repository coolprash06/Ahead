// Generates AI step breakdowns for the seed's assignments and caches them in
// src/lib/seed-steps.json, so the demo never depends on a live LLM call.
// Run: npx tsx --env-file=.env.local eval/gen-seed-steps.mts
import { writeFileSync } from "node:fs";
import { generateSteps } from "../src/lib/ai/steps.ts";
import { estimateHours } from "../src/lib/breakdown.ts";
import { BRIEFS, SEED_COURSES, SEED_SCHEDULE } from "../src/lib/seed.ts";

const out: Record<string, { title: string; share: number }[]> = {};
for (const [cid, slug, name, kind, weightage] of SEED_SCHEDULE) {
  const id = `${cid}-${slug}`;
  if (!BRIEFS[id]) continue;
  const course = SEED_COURSES.find((c) => c.id === cid)!;
  const r = await generateSteps({ courseTitle: course.title, assignmentName: name, brief: BRIEFS[id], estHours: estimateHours(kind, weightage) });
  out[id] = r.steps;
  console.log(`${id} (${r.model}):`);
  for (const s of r.steps) console.log(`  ${String(s.share).padStart(5)}%  ${s.title}`);
}
writeFileSync(new URL("../src/lib/seed-steps.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote src/lib/seed-steps.json");
