// POST { profile } -> NDJSON status lines, then { summary }: one sentence for the Your Twin profile card.
// `profile` is twin.ts summaryContext(): a short text slice, no grades per component, no chat text.

import { z } from "zod";
import { summarizeTwin } from "@/lib/ai/onboard";
import { statusStream } from "@/lib/llm";

export const maxDuration = 30;

const Body = z.object({ profile: z.string().min(10).max(1500) });

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  return statusStream((status) => summarizeTwin(parsed.data.profile, status));
}
