// POST { situation, courses } -> NDJSON status lines, then { parsed } (ai/onboard.ts).
// Sends only the student's own text plus course and topic names. Nothing is stored here.

import { z } from "zod";
import { parseSituation } from "@/lib/ai/onboard";
import { statusStream } from "@/lib/llm";

export const maxDuration = 60;

const Body = z.object({
  situation: z.string().trim().min(10).max(2000),
  courses: z.array(z.object({ id: z.string().max(40), title: z.string().max(200), topics: z.array(z.string().max(120)).max(30) })).max(12),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Write a sentence or two about your situation first." }, { status: 400 });
  return statusStream((status) => parseSituation(parsed.data, status));
}
