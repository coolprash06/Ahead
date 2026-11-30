// Onboarding parser: the student's free-text "describe your situation" ->
// structured twin fields, each with the words it was read from. Usable at any
// point in the semester; the client shows the result as a list of changes
// the student reviews before anything is applied (components/TwinView.tsx).
//
// Only the student's text, their course names and those courses' topic names
// are sent. Grades typed into the form never go through the model.

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import { GOALS, GRADES, STUDY_TIMES, STYLES } from "../twin";

export interface OnboardRequest {
  situation: string;
  courses: { id: string; title: string; topics: string[] }[];
}

const N = z.number().nullable();
const Quote = z.string().describe("the student's exact words this was read from (<=15 words), or '' if not stated");

const Parsed = z.object({
  weekOfSemester: z.object({ value: z.number().int().nullable(), quote: Quote }),
  cgpa: z.object({ value: N, quote: Quote }),
  targetCgpa: z.object({ value: N, quote: Quote }),
  goal: z.object({ value: z.enum(GOALS).nullable(), quote: Quote }),
  hoursPerWeek: z.object({ value: N, quote: Quote }),
  constraints: z.array(z.object({ value: z.string(), quote: Quote })).describe("time constraints: job, fest, travel, health"),
  eveOfDeadline: z.object({ value: z.boolean().nullable(), quote: Quote }),
  preferredStudyTime: z.object({ value: z.enum(STUDY_TIMES).nullable(), quote: Quote }),
  sessionLengthMin: z.object({ value: N, quote: Quote }),
  styles: z.object({ value: z.array(z.enum(STYLES)), quote: Quote }).describe("how they like things explained; [] if not stated"),
  mathComfort: z.object({ value: z.number().int().min(1).max(5).nullable(), quote: Quote }),
  courses: z.array(
    z.object({
      courseId: z.string(),
      weakTopics: z.array(z.object({ topic: z.string(), quote: Quote })),
      strongTopics: z.array(z.object({ topic: z.string(), quote: Quote })),
      targetGrade: z.object({ value: z.enum(GRADES).nullable(), quote: Quote }),
      confidence: z.object({ value: z.number().int().min(1).max(5).nullable(), quote: Quote }).describe("1 lost .. 5 on top of it"),
    }),
  ),
});
export type ParsedSituation = z.infer<typeof Parsed>;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export async function parseSituation(req: OnboardRequest, onStatus?: StatusFn) {
  const system = [
    "You turn a university student's description of their semester into structured fields for their study profile.",
    "Only fill a field if the text states or clearly implies it; otherwise value = null (or []) and quote = ''. Never guess.",
    "Every filled field needs quote = the student's exact words it came from.",
    "goal: pass (just pass), grade-up (improve grades), top (top grades), catch-up (behind, needs to catch up).",
    "eveOfDeadline = true if they say they work the night before / last minute.",
    "Topics: use ONLY the exact topic names listed for that course; map what they say to the closest listed topic, skip if none fits. Only include courses they mention.",
  ].join("\n");
  const courses = req.courses.map((c) => `${c.id} (${c.title}): ${c.topics.join("; ")}`).join("\n");
  const user = `Courses (id (title): topics):\n${courses}\n\nStudent wrote:\n"""${req.situation}"""`;
  const res = await extractJson({ schema: Parsed, schemaName: "situation", system, user, onStatus, reasoningEffort: "low" });

  // Keep only course ids / topic names that exist; blank quotes that aren't really in the text.
  const text = norm(req.situation);
  const q = (s: string) => (s && text.includes(norm(s)) ? s.trim() : "");
  const d = res.data;
  const fix = <T extends { quote: string }>(x: T): T => ({ ...x, quote: q(x.quote) });
  const out: ParsedSituation = {
    ...d,
    weekOfSemester: fix(d.weekOfSemester),
    cgpa: fix(d.cgpa),
    targetCgpa: fix(d.targetCgpa),
    goal: fix(d.goal),
    hoursPerWeek: fix(d.hoursPerWeek),
    constraints: d.constraints.map(fix).filter((c) => c.value.trim()),
    eveOfDeadline: fix(d.eveOfDeadline),
    preferredStudyTime: fix(d.preferredStudyTime),
    sessionLengthMin: fix(d.sessionLengthMin),
    styles: fix(d.styles),
    mathComfort: fix(d.mathComfort),
    courses: d.courses.flatMap((c) => {
      const course = req.courses.find((x) => x.id === c.courseId);
      if (!course) return [];
      const topic = (n: string) => course.topics.find((t) => norm(t) === norm(n)) ?? null;
      const topics = (xs: { topic: string; quote: string }[]) =>
        xs.flatMap((x) => {
          const t = topic(x.topic);
          return t ? [{ topic: t, quote: q(x.quote) }] : [];
        });
      return [{ ...c, weakTopics: topics(c.weakTopics), strongTopics: topics(c.strongTopics), targetGrade: fix(c.targetGrade), confidence: fix(c.confidence) }];
    }),
  };
  return { parsed: out, model: res.model, source: res.source };
}

// ---------------- one-sentence summary ----------------

const Summary = z.object({ summary: z.string().describe("one sentence, max 25 words") });

export async function summarizeTwin(profile: string, onStatus?: StatusFn) {
  const system =
    'Write ONE sentence (max 25 words) describing this student for their own profile card, in the style: "Eve-of-deadline worker, learns best through analogies, strong in retrieval, struggling with RAG evaluation." Exactly 4 comma-separated traits: work habit, how they learn best, ONE strength (the single most notable strong topic), ONE struggle (the single most pressing weak topic). Shorten topic names to 1-3 words. No name, no "you", only facts from the profile.';
  const res = await extractJson({ schema: Summary, schemaName: "summary", system, user: profile, onStatus, model: process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b", reasoningEffort: "low", temperature: 0.3 });
  return { summary: res.data.summary.trim(), model: res.model };
}
