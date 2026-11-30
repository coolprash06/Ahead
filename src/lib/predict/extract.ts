// Past papers -> exams -> questions mapped to course topics (server / scripts only).
//
// 1. A PDF may hold several exams (e.g. a Mid-Sem and a Comprehensive): a new exam starts on a page with an
//    exam header ("Mid-Sem Test (Closed Book)", "Comprehensive Exam", "Quiz"). The header gives the exam type,
//    semester, date and total marks (read from the content, not the file name).
// 2. Answer key: the exam text mentions an answer key / solutions / marking scheme, or a companion
//    "<name>-key.pdf" sits next to the paper.
// 3. One gpt-oss-120b call per exam: every question with its number, stem (no MCQ options), marks, type, the
//    course topic it tests (exact name, or "unmatched"), a short subject area, and the key's answer if any.

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import { examLabel, QTYPES, type ExamKind, type ExamMeta, type QuestionRef } from "./score";

export async function pdfPagesRaw(bytes: Uint8Array): Promise<string[]> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  return (text as string[]).map((t) => t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim());
}

const HEADER = /(Mid[- ]?Sem(?:ester)?\s*(?:Test|Exam(?:ination)?)|Comprehensive\s*Exam(?:ination)?|End[- ]?Sem(?:ester)?\s*Exam(?:ination)?|Final\s*Exam(?:ination)?|Quiz\s*-?\s*\d*)\s*(?:\((?:Closed|Open)\s*Book\))?/i;
// Narrow on purpose: "multiple solution paths" in a question must not count as a key.
const KEY_HINT = /\b(answer\s*key|solutions?\s*(?::|to\s+(?:the\s+)?(?:mid|comp|quiz|exam|test))|marking\s*scheme|scheme\s*of\s*evaluation|model\s*answers?)\b/i;

function kindOf(h: string): ExamKind {
  if (/mid/i.test(h)) return "midsem";
  if (/compre|end[- ]?sem|final/i.test(h)) return "compre";
  if (/quiz/i.test(h)) return "quiz";
  return "other";
}

export interface RawExam {
  meta: ExamMeta;
  text: string;
  file: string;
}

/** Split a paper's pages into exams and read each header. `hasKeyFile`: a "<name>-key.pdf" companion exists. */
export function splitExams(pages: string[], file: string, hasKeyFile = false): RawExam[] {
  const starts = pages.map((p, i) => (i === 0 || HEADER.test(p.slice(0, 600)) ? i : -1)).filter((i) => i >= 0);
  const fileYear = Number(/(20\d\d)/.exec(file)?.[1] ?? 0) || null;
  return starts.map((s, k) => {
    const text = pages.slice(s, starts[k + 1] ?? pages.length).join("\n\n");
    const head = text.slice(0, 900);
    const kind = kindOf(HEADER.exec(head)?.[1] ?? "");
    const sem = /(First|Second|Summer)\s+Semester\s+(\d{4})\s*[-–]\s*(\d{2,4})/i.exec(head);
    const d = /Date\s*:?\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})/i.exec(head);
    const date = d ? `${d[3]}-${d[2]!.padStart(2, "0")}-${d[1]!.padStart(2, "0")}` : null;
    const marks = Number(/Marks\s*:?\s*(\d{1,3})/i.exec(head)?.[1] ?? NaN);
    const hasKey = hasKeyFile || KEY_HINT.test(text);
    const id = `${kind}-${date ? date.slice(0, 7) : (fileYear ?? `x${k}`)}`;
    return {
      file,
      text,
      meta: {
        id,
        label: examLabel(kind, date, fileYear),
        kind,
        date,
        semester: sem ? `${sem[1]} Semester ${sem[2]}-${sem[3]}` : null,
        totalMarks: Number.isFinite(marks) ? marks : null,
        hasKey,
        origin: "committed",
      },
    };
  });
}

const Extracted = z.object({
  questions: z.array(
    z.object({
      number: z.string().describe("question number as printed, normalised like 'Q1.a', 'Q2.c.iv', 'Q3.b(ii)'"),
      text: z.string().describe("the question stem, max 50 words; no MCQ options"),
      marks: z.number().nullable().describe("marks for THIS item; for a group like '8X0.5=4M' each item gets 0.5"),
      type: z.enum(QTYPES),
      topic: z.string().describe("EXACT course topic name from the list, or 'unmatched'"),
      area: z.string().describe("1-4 word subject name, e.g. 'Self-attention', 'Scaling laws', 'Python basics'"),
      answer: z.string().nullable().describe("the official answer / correct option from the paper's answer key, else null"),
    }),
  ),
});

export interface ExtractedQuestion extends QuestionRef {
  text: string;
  answer: string | null;
}

/** One LLM call: every question in one exam, mapped to the course topics. */
export async function extractQuestions(exam: RawExam, topics: { name: string; summary: string }[], onStatus?: StatusFn, model?: string) {
  const names = new Map(topics.map((t) => [t.name.toLowerCase(), t.name]));
  const res = await extractJson({
    schema: Extracted,
    schemaName: "exam_questions",
    reasoningEffort: "low",
    onStatus,
    model,
    system:
      "You extract every question from a university exam paper (text extracted from a PDF; some parts may be missing because they were images). " +
      "One entry per item that carries its own marks: sub-questions separately, and each MCQ / fill-in item separately. Skip instructions and headers. " +
      `type: one of ${QTYPES.join(", ")} (mcq = pick an option; design = design/scenario/architecture; diagram = 'draw/with a figure'). ` +
      "topic: the course topic this question mainly tests, copied EXACTLY from the list; if no topic clearly covers it, 'unmatched'. " +
      "area: a short subject name for the question, always filled (also when unmatched). " +
      (exam.meta.hasKey ? "The paper includes an answer key: copy each item's answer (concise) into answer. " : "There is no answer key: answer = null. ") +
      `\n\nCourse topics:\n${topics.map((t) => `- ${t.name}: ${t.summary.slice(0, 110)}`).join("\n")}`,
    user: exam.text.slice(0, 12_000),
  });
  const questions: ExtractedQuestion[] = res.data.questions.map((q) => ({
    exam: exam.meta.id,
    q: q.number.trim(),
    marks: q.marks,
    type: q.type,
    topic: names.get(q.topic.trim().toLowerCase()) ?? null,
    area: q.area.trim() || "Other",
    text: q.text.trim(),
    answer: exam.meta.hasKey ? q.answer : null,
  }));
  return { questions, model: res.model, source: res.source };
}

/** Strip question text and answers: what may be committed / sent around. */
export const toRef = (q: ExtractedQuestion): QuestionRef => ({ exam: q.exam, q: q.q, marks: q.marks, type: q.type, topic: q.topic, area: q.area });
