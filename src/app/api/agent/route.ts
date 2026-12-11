// POST: one turn of an agent session -> NDJSON: status lines, "trace" and "progress" events while the agents
// work, then { view } (types.ts AgentView). { type: "load" } only reads the session, and says which files DEMO_MODE allows.
// The body carries the same twin slice as the doubt chat; sessions live in this server's memory.
// Only with DEMO_MODE=1, they are also written to eval/out/demo/ as evidence for the evals (record.ts).

import { z } from "zod";
import { recorded } from "@/lib/agents/record";
import { demoSources } from "@/lib/agents/scope";
import { loadView, runTurn } from "@/lib/agents/session";
import { CHOICES, EXPORT_FORMATS } from "@/lib/agents/types";
import { RouteError, statusStream } from "@/lib/llm";
import { DEPTHS, LEVELS, MAX_RULES_CHARS, RULE_TAGS, rulesFit, STYLES } from "@/lib/twin";

export const maxDuration = 300;

const Text = z.string().trim().max(1000);
const Style = z.enum(STYLES);
const Reply = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({
    action: z.literal("edit"),
    text: Text.optional(),
    removeTasks: z.array(z.string().max(20)).max(30).optional(),
    keep: z.array(z.number().int().min(0)).max(10).optional(),
    title: z.string().max(120).optional(),
    format: z.enum(EXPORT_FORMATS).optional(),
  }),
  z.object({ action: z.literal("reject"), text: Text.optional() }),
  z.object({ action: z.literal("choose"), choices: z.record(z.string().max(60), z.enum(CHOICES)) }),
  z.object({ action: z.literal("message"), text: Text.min(1) }),
]);
const Body = z.object({
  threadId: z.uuid(),
  input: z.discriminatedUnion("type", [z.object({ type: z.literal("load") }), z.object({ type: z.literal("continue") }), z.object({ type: z.literal("say"), text: Text.min(1) }), z.object({ type: z.literal("reply"), reply: Reply })]),
  student: z.object({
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
    detailedPapers: z.array(z.string().max(80)).max(30),
    file: z.string().max(80).nullable(),
    notes: z.string().max(3000),
  }),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const { threadId, input, student } = parsed.data;

  return statusStream(async (_status, emit) => {
    if (input.type === "load") return { view: await loadView(threadId), demo: demoSources() };
    try {
      return { view: await recorded(threadId, input, student, () => runTurn(threadId, input, student, emit)) };
    } catch (err) {
      if (err instanceof RouteError) throw err;
      console.error("Agent turn failed:", err);
      throw new RouteError("The agents stopped on an error. Press Continue to pick up where they left off.");
    }
  });
}
