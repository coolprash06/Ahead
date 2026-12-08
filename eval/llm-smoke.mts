// Live smoke test for the LLM wrapper. Run: npx tsx --env-file=.env.local eval/llm-smoke.mts
import { z } from "zod";
import { extractJson } from "../src/lib/llm.ts";
const t0 = Date.now();
const r = await extractJson({
  schema: z.object({ answer: z.string(), checkQuestion: z.string() }),
  schemaName: "smoke",
  system: "You are a tutor. Answer in one sentence, then ask one short check question.",
  user: "What is an embedding?",
});
console.log("model:", r.model, "fallback:", r.usedFallback, "ms:", Date.now() - t0);
console.log(JSON.stringify(r.data, null, 1));
