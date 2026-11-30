// Saves full answers for the questions asked on stage, so the demo still works if Groq's daily quota runs
// out (served by ai/chat.ts only then). Model: GROQ_BUILD_MODEL, else GROQ_MODEL, else gpt-oss-120b; the
// script refuses to save an answer from any other model (e.g. a silent fallback).
// Usage: LLM_NO_FALLBACK=1 [GROQ_BUILD_MODEL=...] npx tsx --env-file=.env.local eval/gen-demo-cache.mts "What is quantization?" "..."
import { readFileSync, writeFileSync } from "node:fs";
import { answerDoubt } from "../src/lib/ai/chat";
import { BUILD_MODEL } from "../src/lib/llm";
import { materialFor } from "../src/lib/rag/courses";
import { buildSeed } from "../src/lib/seed";
import { doubtSlice } from "../src/lib/twin";

const FILE = "src/lib/rag/generated/demo-cache.json";
const qs = process.argv.slice(2);
if (!qs.length) throw new Error("Pass the demo questions as arguments.");
const model = BUILD_MODEL();
const s = buildSeed(new Date().toISOString().slice(0, 10));
const course = s.courses.find((c) => c.id === "llm")!;
const topics = materialFor("llm")!.meta.topics.map((t) => t.name);
const cache = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, unknown>;
for (const q of qs) {
  const a = await answerDoubt({ courseId: "llm", courseTitle: course.title, turns: [{ role: "student", text: q }], anchorQuestion: null, pendingCheck: null, tried: [], slice: doubtSlice(s, "llm", topics) }, undefined, model);
  if (a.model !== model) throw new Error(`Got ${a.model}, not ${model}: not saving.`);
  cache[a.demoKey] = a.raw;
  console.log(`saved "${q}" (${model}) -> ${a.topic} @ ${a.level} via ${a.approach} (${a.citations.length} citations)`);
}
writeFileSync(FILE, JSON.stringify(cache, null, 1) + "\n");
