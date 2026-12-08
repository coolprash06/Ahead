// POST ChatRequest -> NDJSON status lines, then { answer, checkQuestion, topic, citations, ... }.
// The only twin data in the body is the doubt slice (twin.ts doubtSlice); the
// question text also goes to Qdrant for retrieval. Nothing is stored here.

import { z } from "zod";
import { answerDoubt } from "@/lib/ai/chat";
import { CHAPTER_IDS } from "@/lib/course";
import { RouteError, statusStream } from "@/lib/llm";
import { isMissingIndex } from "@/lib/rag/qdrant";
import { DEPTHS, LEVELS, MAX_RULES_CHARS, RULE_TAGS, rulesFit, STYLES } from "@/lib/twin";

export const maxDuration = 60;

const Style = z.enum(STYLES);
const Body = z.object({
  turns: z.array(z.object({ role: z.enum(["student", "tutor"]), text: z.string().max(4000) })).min(1).max(12),
  anchorQuestion: z.string().max(800).nullable(),
  pendingCheck: z.string().max(500).nullable(),
  tried: z.array(Style).max(6),
  slice: z
    .object({
      rules: z.array(z.object({ tag: z.enum(RULE_TAGS), text: z.string().max(MAX_RULES_CHARS) })).refine(rulesFit),
      styles: z.array(Style).max(6),
      depth: z.enum(DEPTHS).nullable(),
      mathComfort: z.number().min(1).max(5).nullable(),
      prefersCode: z.boolean().nullable(),
      weak: z.array(z.string().max(120)).max(30),
      strong: z.array(z.string().max(120)).max(30),
      levels: z.record(z.string().max(120), z.enum(LEVELS)),
      worked: z.array(Style).max(6),
      failed: z.array(Style).max(6),
    })
    .nullable(),
  detailedPapers: z.array(z.string().max(80)).max(30).optional(),
  // Limit the search to one file (source key, checked against the manifest) or one chapter.
  source: z.string().max(80).nullable().optional(),
  chapter: z.enum(CHAPTER_IDS).nullable().optional(),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const body = parsed.data;
  if (body.turns.at(-1)!.role !== "student") return Response.json({ error: "Last turn must be the student's." }, { status: 400 });

  return statusStream(async (status) => {
    status("Searching the lectures…");
    try {
      return await answerDoubt(body, status);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Qdrant")) {
        console.error(err.message);
        if ((body.source || body.chapter) && isMissingIndex(err)) throw new RouteError("Asking about a single file or chapter isn't set up yet: run `npm run index-fields` once, or search everything.", 502);
        throw new RouteError("Couldn't search the course material right now. Try again in a moment.", 502);
      }
      throw err;
    }
  });
}
