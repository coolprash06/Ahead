// Handout extraction (feature 2.1): course handout text -> evaluation scheme.
//
// The LLM decides WHAT is graded (component, kind, weightage, date) and must
// quote the handout line it read each one from. Dates it cannot pin down
// ("to be announced", "as per timetable") come back null and are shown as TBA,
// never guessed. Deterministic code (src/lib/importHandout.ts) turns the
// reviewed result into assessments and tasks.
//
// Only the public handout text is sent to the LLM.

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import { COMPONENT_KINDS as KINDS } from "../types";

export const HandoutSchema = z.object({
  courseCode: z.string().describe("Course number exactly as printed, e.g. 'CS F372'"),
  courseTitle: z.string().describe("Course title, e.g. 'Operating Systems'"),
  components: z
    .array(
      z.object({
        name: z.string().describe("Component name as in the handout, e.g. 'Quiz 1', 'Mid-Semester Test', 'Assignment 2'"),
        kind: z.enum(KINDS).describe("Closest kind. 'other' for attendance, class participation, viva without a date, etc."),
        weightage: z.number().describe("Percent of the final grade. Convert marks to percent if the handout gives marks out of a total."),
        date: z
          .string()
          .nullable()
          .describe("YYYY-MM-DD if the handout gives a specific day; null if TBA, 'as per timetable', a range, or missing"),
        dateText: z.string().describe("The date exactly as written in the handout (e.g. '09/12 AN', 'TBA', 'As per timetable'); empty if none"),
        sourceQuote: z.string().describe("The handout row or sentence this component was read from, copied verbatim (whitespace may be collapsed)"),
        brief: z.string().nullable().describe("One-line description of the work if the handout describes it, else null"),
      }),
    )
    .describe("Every graded component in the evaluation scheme, in handout order"),
  topics: z
    .array(
      z.object({
        name: z.string().describe("Syllabus topic, 2-6 words, e.g. 'CPU scheduling'"),
        lectures: z.number().describe("Number of lectures the course plan spends on it (1 if not stated)"),
      }),
    )
    .describe("5 to 12 main syllabus topics from the course plan, in teaching order; empty if the handout has no course plan"),
});

export type HandoutExtraction = z.infer<typeof HandoutSchema>;

function system(today: string) {
  return `You read university course handouts (BITS Pilani style) and extract the evaluation scheme.
Today's date is ${today}. Dates in the handout usually omit the year: pick the year that puts the date inside the current semester (the one containing today, or starting soon after).
Rules:
- One entry per graded component, in the order they appear. If one row covers several items with separate dates (e.g. "Quiz 1 & 2"), list each item separately and split the weight evenly only if the handout says they are equal; otherwise keep it as one entry.
- Never invent a date. If the date is TBA, "to be announced", "as per timetable", "during lab hours", a week range, or absent, set date to null.
- weightage is the percent of the final grade, read from the weightage column. Table rows are flattened into one line, so do not confuse date digits (e.g. "20/10") or durations ("90 min") with the weightage. The weightages normally sum to 100.
- sourceQuote must be copied from the handout text, not paraphrased.
- brief describes the actual work (e.g. "build an LL(1) parser for MiniC with error recovery") if the handout describes it anywhere; never a duration, "take home", "open book" or "closed book". Otherwise null.
- topics come from the course plan / lecture-wise plan, named after the subject matter ("Topics to be covered" column, not the learning objectives); group lectures into 5-12 topics and count lectures per topic.`;
}

/**
 * Handouts can be long (course plan, reading lists, policies). Keep the header
 * (code + title), the course plan and the evaluation scheme, within a budget
 * that fits Groq's per-minute token limit.
 */
export function trimHandout(text: string, budget = 18000): string {
  const t = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (t.length <= budget) return t;
  const head = t.slice(0, 2500);
  const ev = t.search(/evaluation\s*(scheme|components?|pattern)|evaluation\b/i);
  const evStart = ev >= 0 ? Math.max(2500, ev - 300) : t.length;
  const evalPart = ev >= 0 ? t.slice(evStart, evStart + 5000) : "";
  const middleBudget = budget - head.length - evalPart.length;
  const middle = t.slice(2500, Math.min(evStart, 2500 + Math.max(0, middleBudget)));
  return [head, middle, evalPart].filter(Boolean).join("\n...\n");
}

export async function extractHandout(text: string, today: string, onStatus?: StatusFn) {
  const user = trimHandout(text);
  const t0 = Date.now();
  const r = await extractJson({ schema: HandoutSchema, schemaName: "course_handout", system: system(today), user, onStatus });
  return { ...r, ms: Date.now() - t0, chars: user.length };
}

/** PDF bytes -> plain text (server or Node scripts). */
export async function pdfToText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}
