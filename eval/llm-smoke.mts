// Live smoke test for the Groq wrapper. Run: npx tsx --env-file=.env.local eval/llm-smoke.mts
import { z } from "zod";
import { extractJson } from "../src/lib/llm.ts";
const schema = z.object({
  components: z.array(z.object({
    name: z.string(),
    weightage: z.number(),
    date: z.string().nullable(),
    sourceQuote: z.string(),
  })),
});
const handout = `EVALUATION SCHEME
Component | Duration | Weightage (%) | Date & Time | Nature
Quiz 1 | 30 min | 10 | 12/09 | Closed Book
Mid-Semester Test | 90 min | 30 | 08/10 FN | Closed Book
Assignment | - | 15 | To be announced in class | Open
Comprehensive Exam | 180 min | 45 | 09/12 AN | Closed Book`;
const t0 = Date.now();
const r = await extractJson({
  schema, schemaName: "evaluation_scheme",
  system: "Extract every evaluation component from the course handout. Dates as YYYY-MM-DD assuming year 2026, or null if not fixed. sourceQuote is the exact handout row.",
  user: handout,
});
console.log("model:", r.model, "fallback:", r.usedFallback, "ms:", Date.now() - t0);
console.log(JSON.stringify(r.data, null, 1));
