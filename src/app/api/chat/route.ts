// POST ChatRequest -> NDJSON status lines, then { answer, checkQuestion, topic, citations, ... }.
// The only twin data in the body is the doubt slice (twin.ts doubtSlice); the
// question text also goes to Qdrant for retrieval. Nothing is stored here.

import { z } from "zod";
import { answerDoubt } from "@/lib/ai/chat";
import { RouteError, statusStream } from "@/lib/llm";
import { materialFor, materialStatus } from "@/lib/rag/courses";
import { LEVELS, STRENGTHS, STYLES } from "@/lib/twin";

export const maxDuration = 60;

const Style = z.enum(STYLES);
const Body = z.object({
  courseId: z.string().max(40),
  courseTitle: z.string().max(200),
  turns: z.array(z.object({ role: z.enum(["student", "tutor"]), text: z.string().max(4000) })).min(1).max(12),
  anchorQuestion: z.string().max(800).nullable(),
  pendingCheck: z.string().max(500).nullable(),
  tried: z.array(Style).max(6),
  slice: z
    .object({
      strength: z.enum(STRENGTHS),
      styles: z.array(Style).max(6),
      depth: z.enum(["short", "detailed"]),
      mathComfort: z.number().min(1).max(5),
      prefersCode: z.boolean(),
      language: z.string().max(40),
      phrasing: z.enum(["vague", "precise", "conceptual", "procedural"]).nullable(),
      weak: z.array(z.string().max(120)).max(30),
      strong: z.array(z.string().max(120)).max(30),
      levels: z.record(z.string().max(120), z.enum(LEVELS)),
      worked: z.array(Style).max(6),
      failed: z.array(Style).max(6),
    })
    .nullable(),
  detailedPapers: z.array(z.string().max(80)).max(30).optional(),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const body = parsed.data;
  if (body.turns.at(-1)!.role !== "student") return Response.json({ error: "Last turn must be the student's." }, { status: 400 });
  const m = materialFor(body.courseId);
  if (!m || materialStatus(m).level === "empty") return Response.json({ error: "No course material for this subject yet: add files under data/courses/ and run npm run ingest." }, { status: 404 });

  return statusStream(async (status) => {
    status("Searching the lectures…");
    try {
      return await answerDoubt(body, status);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Qdrant")) {
        console.error(err.message);
        throw new RouteError("Couldn't search the course material right now. Try again in a moment.", 502);
      }
      throw err;
    }
  });
}
