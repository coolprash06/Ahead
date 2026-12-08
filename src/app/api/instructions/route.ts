// POST { text } -> NDJSON status lines, then { rules, learning, unclear, dropped } (ai/instructions.ts).
// Sends only the student's own text. Nothing is stored here.

import { z } from "zod";
import { parseInstructions } from "@/lib/ai/instructions";
import { statusStream } from "@/lib/llm";
import { MAX_RULES_CHARS } from "@/lib/twin";

export const maxDuration = 60;

const Body = z.object({ text: z.string().trim().min(1).max(MAX_RULES_CHARS) });

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: `Write something first (up to ${MAX_RULES_CHARS} characters).` }, { status: 400 });
  return statusStream(async (status) => ({ ...(await parseInstructions(parsed.data.text, status)) }));
}
