// Runs live extraction on the placeholder sample handout and caches the result
// (src/lib/sample-handout.json) so the demo works without a live LLM call.
// Run: npx tsx --env-file=.env.local eval/gen-sample-extraction.mts
import { readFileSync, writeFileSync } from "node:fs";
import { extractHandout, pdfToText } from "../src/lib/ai/handout.ts";
const text = await pdfToText(new Uint8Array(readFileSync("public/sample-handout.pdf")));
const r = await extractHandout(text, "2026-12-01");
console.log("model:", r.model, "fallback:", r.usedFallback, "ms:", r.ms, "chars:", r.chars);
console.log(JSON.stringify(r.data, null, 1));
writeFileSync("src/lib/sample-handout.json", JSON.stringify(r.data, null, 1) + "\n");
