// POST CuratorRequest -> NDJSON status lines, then { proposals, dropped }.
// Twin Curator agent: runs once per doubt-chat session (ai/curator.ts).

import { z } from "zod";
import { curate } from "@/lib/ai/curator";
import { statusStream } from "@/lib/llm";
import { materialFor } from "@/lib/rag/courses";

export const maxDuration = 60;

const S = z.string().max(200).nullable().optional();
const Body = z.object({
  courseId: z.string().max(40),
  courseTitle: z.string().max(200),
  turns: z
    .array(z.object({ role: z.enum(["student", "tutor"]), text: z.string().max(4000), topic: S, approach: S, level: S, check: z.string().max(500).nullable().optional(), verdict: S }))
    .min(2)
    .max(40),
  twin: z.string().max(2000),
  locked: z.array(z.string().max(200)).max(40),
  topics: z.array(z.string().max(200)).max(40),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  // Scoped to ONE subject: proposals may only name that subject's own topics (from the server's map, not the client's list).
  const m = materialFor(parsed.data.courseId);
  if (!m || !m.meta.topics.length) return Response.json({ error: "No topic map for this subject yet." }, { status: 404 });
  return statusStream((status) => curate({ ...parsed.data, topics: m.meta.topics.map((t) => t.name) }, status));
}
