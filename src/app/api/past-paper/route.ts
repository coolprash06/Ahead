// POST a past exam paper PDF (multipart "file", "courseId") -> NDJSON status lines, then the exams in it with
// every question mapped to the course topics (Gemini Flash, one call per exam; on its daily quota: Groq gpt-oss-20b, labelled). Only the paper's own text and
// the course topic list go to the AI; nothing about the student. Nothing is stored here: the browser keeps it.

import { GEMINI_MODEL, RouteError, statusStream } from "@/lib/llm";
import { extractQuestions, pdfPagesRaw, splitExams } from "@/lib/predict/extract";
import { materialFor } from "@/lib/rag/courses";

export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_EXAMS = 3;

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected a PDF upload." }, { status: 400 });
  }
  const file = form.get("file");
  const m = materialFor(String(form.get("courseId") ?? ""));
  if (!m || !m.meta.topics.length) return Response.json({ error: "This subject has no topic map yet: add its material and run npm run ingest first, so questions can be mapped to its topics." }, { status: 404 });
  if (!(file instanceof File)) return Response.json({ error: "No file uploaded." }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "That PDF is over 4 MB." }, { status: 413 });

  let pages: string[];
  try {
    pages = await pdfPagesRaw(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return Response.json({ error: "Couldn't read that file as a PDF." }, { status: 400 });
  }
  if (pages.join("").replace(/\s/g, "").length < 200) {
    return Response.json({ error: "This PDF has almost no text (it may be a scanned image). Upload the original paper PDF." }, { status: 422 });
  }
  const name = file.name.replace(/[^\w.\- ]/g, "").slice(0, 80) || "paper.pdf";
  const exams = splitExams(pages, name).slice(0, MAX_EXAMS);

  return statusStream(async (status) => {
    const out = [];
    for (const [i, e] of exams.entries()) {
      status(`Reading ${e.meta.label}${exams.length > 1 ? ` (${i + 1} of ${exams.length})` : ""}…`);
      try {
        const r = await extractQuestions(e, m.meta.topics, status, GEMINI_MODEL());
        out.push({ exam: { ...e.meta, origin: "upload" as const }, questions: r.questions.map((q) => ({ exam: q.exam, q: q.q, marks: q.marks, type: q.type, topic: q.topic, area: q.area, text: q.text })), model: r.model, source: r.source });
      } catch (err) {
        if (err instanceof RouteError) throw err;
        console.error("past-paper extraction failed:", err instanceof Error ? err.message : err);
        throw new RouteError("The AI couldn't read the questions. Try again in a minute.");
      }
    }
    return { exams: out, fileName: name };
  });
}
