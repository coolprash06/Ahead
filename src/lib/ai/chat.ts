// Doubt chat: hybrid retrieval over the course material + an answer adapted
// to the student's twin slice (server side).
//
// One gpt-oss-120b call per message does four jobs, to stay inside Groq's
// free-tier token budget: judge the student's reply to the last check
// question, pick the topic, answer at the right level (switching approach if
// the last one didn't land), and ask one new check question.

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import { materialFor, prerequisitesOf } from "../rag/courses";
import { hybridSearch } from "../rag/qdrant";
// Saved answers to the questions asked on stage (gpt-oss-120b, or Gemini Flash as plan B; `_models` says which),
// served only if the daily quota runs out (eval/gen-demo-cache.mts writes it).
import demoCache from "../rag/generated/demo-cache.json";
import { LEVELS, STYLES, type DoubtSlice, type ExplanationStyle, type Level } from "../twin";

export interface ChatTurn {
  role: "student" | "tutor";
  text: string;
}

export interface ChatRequest {
  courseId: string;
  courseTitle: string;
  /** Recent turns, oldest first; the last one is the student's new message. */
  turns: ChatTurn[];
  /** The last real question (not a reply/"still confused"), for retrieval on follow-ups. */
  anchorQuestion: string | null;
  /** Check question the tutor asked last, if the student is replying to it. */
  pendingCheck: string | null;
  /** Approaches already used on this topic in this session. */
  tried: ExplanationStyle[];
  slice: DoubtSlice | null;
  /** Paper slugs the student marked "discussed in detail in class": their full text is searchable (else abstract only). */
  detailedPapers?: string[];
}

interface ChunkPayload {
  id: string;
  /** Subject id: every search is filtered on it (strict per-subject isolation). */
  course: string;
  source: string;
  lecture: number | null;
  title: string;
  kind: "transcript" | "slides" | "tutorial" | "notes" | "image" | "abstract" | "paper";
  section: string | null;
  page: number | null;
  text: string;
  weight: number;
  paper: string | null;
  /** Figure file (notes/), for image-caption chunks. */
  image: string | null;
  cite: string;
  topics: string[];
}

export interface Citation {
  n: number;
  label: string;
  section: string | null;
  passage: string;
  /** Figure file name when the cited chunk is an image caption (shown via /api/course-image). */
  image?: string | null;
}

export const SCOPES = ["lecture", "related", "unrelated"] as const;
export type Scope = (typeof SCOPES)[number];

const Answer = z.object({
  scope: z.enum(SCOPES).describe("lecture = the excerpts cover it; related = on the course subject but not in the excerpts; unrelated = nothing to do with the course"),
  reply_to_check: z.enum(["understood", "partly", "not_yet", "not_a_reply"]),
  confused: z.boolean().describe("student says they are still confused / didn't get it"),
  topic: z.string().describe("one topic name from the list, or 'unmatched'"),
  level: z.enum(LEVELS),
  approach: z.enum(STYLES),
  prerequisite: z.string().nullable().describe("weak prerequisite explained first, else null"),
  answer: z.string().describe("markdown; cite excerpts inline as [1], [2]"),
  check_question: z.string().nullable(),
  citations: z.array(z.object({ n: z.number().int(), quote: z.string().describe("<=25 words copied exactly from excerpt n") })),
});
export type AnswerData = z.infer<typeof Answer>;

const FOLLOW_UP = /confus|don'?t (get|understand)|not (clear|sure)|still|again|another way|lost|huh|\?\?|what do you mean/i;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const sameTopic = (a: string, b: string) => {
  const x = norm(a);
  const y = norm(b);
  return x === y || (x.length > 5 && y.length > 5 && (x.includes(y) || y.includes(x)));
};

const LEVEL_RULE: Record<Level, string> = {
  beginner: "intuition and an everyday analogy first, no jargon, define every technical term in plain words",
  intermediate: "standard explanation plus one concrete example",
  advanced: "precise and formal, use notation/maths where it helps",
};

function profileLines(s: DoubtSlice | null, topics: string[], tried: ExplanationStyle[]): string[] {
  if (!s) return ["No student profile: use intermediate level."];
  const lv = topics.filter((t) => s.levels[t]).map((t) => `${t}: ${s.levels[t]}`);
  const STRENGTH_RULE: Record<DoubtSlice["strength"], string> = {
    weak: "struggling in this subject overall: keep it gentle and concrete",
    "weak-to-intermediate": "still building confidence in this subject: intuition before formalism",
    intermediate: "doing fine in this subject",
    strong: "strong in this subject: be concise and precise, skip the basics",
  };
  const lines = [
    `This subject: ${STRENGTH_RULE[s.strength]}. Use the per-topic level below for the pitch.`,
    `Level per topic: ${lv.join("; ") || (s.strength === "strong" ? "advanced" : s.strength === "intermediate" ? "intermediate" : "beginner")}.`,
    `Prefers: ${s.styles.join(", ")}; length ${s.depth === "short" ? "short (<=150 words)" : "detailed (<=300 words)"}; math comfort ${s.mathComfort}/5${s.prefersCode ? "; likes small code snippets" : ""}; language ${s.language}.`,
  ];
  if (s.worked.length) lines.push(`Approaches that worked for them before: ${s.worked.join(", ")}.`);
  if (s.failed.length) lines.push(`Approaches that failed for them before: ${s.failed.join(", ")} (avoid).`);
  if (s.strong.length) lines.push(`Comfortable with: ${s.strong.slice(0, 4).join("; ")} (good anchors).`);
  if (tried.length) lines.push(`Already tried on this topic this session: ${tried.join(", ")}.`);
  return lines;
}

/**
 * Approach for a re-explanation, chosen in code (not by the model) so a
 * switch is guaranteed: the student's preferred styles first, then a fixed
 * ladder; skip what was already tried this session or failed for them before.
 */
export function nextApproach(req: Pick<ChatRequest, "tried" | "slice">): ExplanationStyle {
  const s = req.slice;
  const ladder: ExplanationStyle[] = [
    ...(s?.worked ?? []),
    ...(s?.styles ?? []),
    "example",
    "step-by-step",
    "analogy",
    ...(s?.prefersCode ? (["code"] as const) : []),
    ...((s?.mathComfort ?? 3) >= 3 ? (["formal"] as const) : []),
    "visual",
  ];
  const avoid = new Set([...req.tried, ...(s?.failed ?? [])]);
  return ladder.find((a) => !avoid.has(a)) ?? ladder.find((a) => a !== req.tried.at(-1)) ?? "example";
}

/** `model`: build-time override (demo cache generation only; the API route never passes it). */
export async function answerDoubt(req: ChatRequest, onStatus?: StatusFn, model?: string) {
  const m = materialFor(req.courseId);
  if (!m) throw new Error("No course material for this course.");
  const last = req.turns.at(-1)!.text;
  const followUp = !!req.pendingCheck || FOLLOW_UP.test(last) || last.split(/\s+/).length < 4;
  const query = followUp && req.anchorQuestion ? `${req.anchorQuestion} ${last}` : last;

  const hits = await hybridSearch<ChunkPayload>(m.collection, req.courseId, query.slice(0, 500), 5, req.detailedPapers ?? []);
  const chunks = hits.map((h) => h.payload);

  // Topics the excerpts are about, most frequent first.
  const freq = new Map<string, number>();
  for (const c of chunks) for (const t of c.topics) freq.set(t, (freq.get(t) ?? 0) + 1);
  const hitTopics = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 3);
  const weakPrereqs = prerequisitesOf(m.meta, hitTopics.slice(0, 1)).filter((p) => req.slice?.weak.some((w) => sameTopic(w, p)));

  const allTopics = m.meta.topics.map((t) => t.name);
  // Token budget: excerpts capped at 140 words (slide pages run to 220; quotes are still checked against the full text),
  // history = the last exchange only (the previous answer + the question before it). Re-explain needs exactly that: the
  // check question comes in separately (pendingCheck), the student's reply is the new message, and `tried` the approaches.
  const excerpts = chunks.map((c, i) => `[${i + 1}] ${c.cite}${c.section ? ` - ${c.section}` : ""}\n${c.text.split(/\s+/).slice(0, 140).join(" ")}`).join("\n\n");
  const history = req.turns
    .slice(0, -1)
    .slice(-2)
    .map((t) => `${t.role === "student" ? "Student" : "Tutor"}: ${t.text.slice(0, t.role === "tutor" ? 350 : 300)}`)
    .join("\n");

  const system = [
    `You are Ahead's tutor for the university course "${req.courseTitle}". Answer from the numbered lecture excerpts (speech-to-text, may contain typos: fix them silently). Cite them inline as [n].`,
    `scope: "lecture" if the excerpts cover the question (if they cover only part, answer that part from them and mark the rest "(general knowledge, not from the lectures)"). "related" if it is about the course's subject but the excerpts don't cover it: answer briefly from general knowledge, no [n] citations, topic = "unmatched". "unrelated" if it has nothing to do with the course: answer = ONE polite line declining, then suggest one lecture-related question they could ask instead; check_question = null, topic = "unmatched". A reply to your check question or "still confused" keeps the scope of the question being discussed.`,
    `Adapt to the student. Levels: beginner = ${LEVEL_RULE.beginner}; intermediate = ${LEVEL_RULE.intermediate}; advanced = ${LEVEL_RULE.advanced}.`,
    ...profileLines(req.slice, hitTopics, req.tried),
    weakPrereqs.length
      ? `This topic builds on ${weakPrereqs.join(", ")}, which the student finds weak: open with a 2-3 sentence refresher of it (set prerequisite).`
      : "",
    req.pendingCheck
      ? "FIRST judge the student's reply to your check question: reply_to_check = understood (correct), partly (on the right track, something missing or wrong) or not_yet (wrong, or 'I don't know'). Use not_a_reply only if they clearly ignore it and ask something new."
      : "reply_to_check = not_a_reply.",
    `If reply_to_check is partly/not_yet or the student is confused: re-explain using approach "${nextApproach(req)}" (set approach to it), one level simpler than before, and begin with "Let me try another way:". If understood: confirm in one line and add one small next step.`,
    `End with exactly ONE short NEW check question in check_question (not inside answer; never repeat an earlier one). It must test only what THIS answer explained, so the student can answer it from your answer alone: never ask about a term or concept the answer didn't explain.`,
    `topic = the one listed topic that clearly covers the student's question: ${allTopics.join("; ")}. Prefer the most specific one (a topic named after the question's subject beats a broader one). If none clearly covers it, topic = "unmatched" (never force the nearest one). approach = the main approach you used.`,
  ]
    .filter(Boolean)
    .join("\n");

  const msg = req.pendingCheck ? `Your check question: "${req.pendingCheck}"\nStudent's reply: ${last.slice(0, 800)}` : `Student: ${last.slice(0, 800)}`;
  const user = `Excerpts:\n${excerpts}\n\n${history ? `Conversation so far:\n${history}\n\n` : ""}${msg}`;

  // Only a fresh first question is looked up: follow-ups depend on the conversation.
  const demoKey = `${req.courseId}:${norm(last)}`;
  const demoData = !req.pendingCheck && !FOLLOW_UP.test(last) ? ((demoCache as unknown as Record<string, AnswerData>)[demoKey] ?? null) : null;
  // "_models" records which model built each saved answer (gpt-oss-120b, or Gemini as plan B), for the label.
  const demoModel = (demoCache as { _models?: Record<string, string> })._models?.[demoKey] ?? "gpt-oss-120b";
  const res = await extractJson({ schema: Answer, schemaName: "tutor_answer", system, user, onStatus, reasoningEffort: "low", temperature: 0.3, demoData, demoModel, ...(model ? { model } : {}) });
  // The model sometimes double-escapes newlines inside the JSON string.
  const a = { ...res.data, answer: res.data.answer.replace(/\\n/g, "\n") };
  // Off-lecture answers carry no citations, no topic and (if unrelated) no check question.
  const scope: Scope = a.scope;
  if (scope !== "lecture") {
    a.answer = a.answer.replace(/\s?\[\d\]/g, "");
    a.citations = [];
    a.topic = "unmatched";
    if (scope === "unrelated") a.check_question = null;
  }

  // Citations: keep only excerpts that exist; show the quoted passage when it
  // really is in the excerpt, else the excerpt's opening words.
  const used = new Set<number>();
  for (const x of a.answer.matchAll(/\[(\d)\]/g)) used.add(Number(x[1]));
  for (const c of a.citations) used.add(c.n);
  const citations: Citation[] = [...used]
    .filter((n) => n >= 1 && n <= chunks.length)
    .sort((x, y) => x - y)
    .map((n) => {
      const c = chunks[n - 1]!;
      const q = a.citations.find((x) => x.n === n)?.quote?.trim();
      const ok = q && q.split(/\s+/).length >= 3 && norm(c.text).includes(norm(q));
      return { n, label: c.cite, section: c.section, passage: ok ? q! : c.text.split(/\s+/).slice(0, 40).join(" ") + "…", image: c.image ?? null };
    });

  return {
    /** Raw model output, for building the demo cache. */
    raw: res.data,
    demoKey,
    scope,
    answer: a.answer,
    checkQuestion: a.check_question?.trim() || null,
    // Exact (normalised) name match only: a loose match would re-introduce forced labels.
    topic: allTopics.find((t) => norm(t) === norm(a.topic)) ?? null,
    level: a.level,
    approach: a.approach,
    prerequisite: a.prerequisite,
    verdict: req.pendingCheck && a.reply_to_check !== "not_a_reply" ? a.reply_to_check : null,
    confused: a.confused,
    followUp,
    citations,
    model: res.model,
    source: res.source,
  };
}
export type ChatAnswer = Awaited<ReturnType<typeof answerDoubt>>;
