// Caches AI steps for the sample handout's upcoming assignment (src/lib/sample-steps.json).
// Run: npx tsx --env-file=.env.local eval/gen-sample-steps.mts
import { writeFileSync } from "node:fs";
import sample from "../src/lib/sample-handout.json" with { type: "json" };
import { generateSteps } from "../src/lib/ai/steps.ts";
import { estimateHours } from "../src/lib/breakdown.ts";
import { assessmentIdFor, isBuildKind, toDraft } from "../src/lib/importHandout.ts";
import type { HandoutExtraction } from "../src/lib/ai/handout.ts";
const d = toDraft(sample as HandoutExtraction);
const out: Record<string, unknown> = {};
for (const [i, c] of d.components.entries()) {
  if (!isBuildKind(c.kind) || (c.date && c.date < "2026-12-01")) continue;
  const r = await generateSteps({ courseTitle: d.courseTitle, assignmentName: c.name, brief: c.brief ?? undefined, estHours: estimateHours(c.kind as never, c.weightage) });
  out[assessmentIdFor(d, i)] = r.steps;
  console.log(c.name, r.model, r.steps);
}
writeFileSync("src/lib/sample-steps.json", JSON.stringify(out, null, 1) + "\n");
