// POST a course handout PDF (multipart field "file") -> extracted evaluation scheme.
// Only the handout's own text is sent to the LLM; nothing about the student.

import { extractHandout, pdfToText } from "@/lib/ai/handout";
import { RouteError, statusStream } from "@/lib/llm";

export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024; // Vercel's request body limit is ~4.5 MB

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected a PDF upload." }, { status: 400 });
  }
  const file = form.get("file");
  const today = String(form.get("today") ?? "").match(/^\d{4}-\d{2}-\d{2}$/)?.[0] ?? new Date().toISOString().slice(0, 10);
  if (!(file instanceof File)) return Response.json({ error: "No file uploaded." }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "That PDF is over 4 MB. Try exporting just the handout pages." }, { status: 413 });

  let text: string;
  try {
    text = await pdfToText(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return Response.json({ error: "Couldn't read that file as a PDF." }, { status: 400 });
  }
  if (text.replace(/\s/g, "").length < 200) {
    return Response.json({ error: "This PDF has almost no text (it may be a scanned image). Upload the original handout PDF." }, { status: 422 });
  }

  // Streams status lines ("busy, retrying…") then the result; see statusStream in llm.ts.
  return statusStream(async (status) => {
    try {
      const r = await extractHandout(text, today, status);
      return { extraction: r.data, model: r.model, source: r.source, usedFallback: r.usedFallback, ms: r.ms };
    } catch (err) {
      console.error("handout extraction failed:", err instanceof Error ? err.message : err);
      throw new RouteError("The AI extraction failed. Try again in a minute, or use the sample handout.");
    }
  });
}
