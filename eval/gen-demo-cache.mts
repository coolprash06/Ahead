// Saves full answers for the questions asked on stage, so the demo still works if Groq's daily quota runs out
// (served by ai/chat.ts only then, labelled "showing a saved answer from <model>").
//   Plan A (live product model):  BUILD_MODEL=openai/gpt-oss-120b npx tsx --env-file=.env.local eval/gen-demo-cache.mts "What is quantization?" "..."
//   Plan B (Gemini Flash):         npx tsx --env-file=.env.local eval/gen-demo-cache.mts "What is quantization?" "..."
// Model: BUILD_MODEL, else GROQ_BUILD_MODEL, else GEMINI_MODEL. No fallback (LLM_NO_FALLBACK is forced): the script refuses
// to save an answer from any other model. Cached: a question already saved by the SAME model is skipped (no tokens);
// pass --regen to redo it. A plan-A run overwrites plan-B answers. The model per answer is stored in "_models".
import { readFileSync, writeFileSync } from "node:fs";
import { answerDoubt } from "../src/lib/ai/chat";
import { BUILD_MODEL } from "../src/lib/llm";
import { materialFor } from "../src/lib/rag/courses";
import { buildSeed } from "../src/lib/seed";
import { doubtSlice } from "../src/lib/twin";

process.env.LLM_NO_FALLBACK = "1";
const FILE = "src/lib/rag/generated/demo-cache.json";
const regen = process.argv.includes("--regen");
const qs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!qs.length) throw new Error("Pass the demo questions as arguments.");
const model = BUILD_MODEL();
const s = buildSeed(new Date().toISOString().slice(0, 10));
const course = s.courses.find((c) => c.id === "llm")!;
const topics = materialFor("llm")!.meta.topics.map((t) => t.name);
const cache = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, unknown> & { _models?: Record<string, string> };
const models = (cache._models ??= {});
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
console.log(`demo cache model: ${model}`);
for (const q of qs) {
  const key = `llm:${norm(q)}`;
  if (!regen && cache[key] && models[key] === model.replace(/^openai\//, "")) {
    console.log(`cached  "${q}" (${model}): skipped`);
    continue;
  }
  const a = await answerDoubt({ courseId: "llm", courseTitle: course.title, turns: [{ role: "student", text: q }], anchorQuestion: null, pendingCheck: null, tried: [], slice: doubtSlice(s, "llm", topics) }, undefined, model);
  if (a.model !== model || a.source !== "primary") throw new Error(`Got ${a.model} (${a.source}), not ${model}: not saving.`);
  cache[a.demoKey] = a.raw;
  models[a.demoKey] = model.replace(/^openai\//, "");
  writeFileSync(FILE, JSON.stringify(cache, null, 1) + "\n"); // after every answer: a crash keeps the finished ones
  console.log(`saved   "${q}" (${model}) -> ${a.topic} @ ${a.level} via ${a.approach} (${a.citations.length} citations)`);
}
