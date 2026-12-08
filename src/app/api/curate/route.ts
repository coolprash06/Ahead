// POST CuratorRequest -> NDJSON status lines, then { proposals, dropped }.
// Twin Curator agent: runs once per doubt-chat session (ai/curator.ts).

import { z } from "zod";
import { curate } from "@/lib/ai/curator";
import { statusStream } from "@/lib/llm";
import { MAX_RULES_CHARS, RULE_TAGS, rulesFit } from "@/lib/twin";

export const maxDuration = 60;

const S = z.string().max(200).nullable().optional();
const Body = z.object({
  turns: z
    .array(z.object({ role: z.enum(["student", "tutor"]), text: z.string().max(4000), topic: S, approach: S, level: S, check: z.string().max(500).nullable().optional(), verdict: S }))
    .min(2)
    .max(40),
  twin: z.string().max(2000),
  locked: z.array(z.string().max(200)).max(40),
  rules: z.array(z.object({ id: z.string().max(80), tag: z.enum(RULE_TAGS), text: z.string().max(MAX_RULES_CHARS) })).refine(rulesFit),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  return statusStream((status) => curate(parsed.data, status));
}
