// Twin Curator agent: after a doubt-chat session (not per message), read the
// session + the relevant twin slice and propose evidence-backed twin updates.
// gpt-oss-20b (small job). The student accepts or rejects each proposal; only
// accepted ones change the twin (source "chat"). Rules, enforced in code:
//   - no update without a verbatim quote from the STUDENT's own messages
//   - never touch fields the student set themselves (they're sent as locked;
//     the client re-checks with proposalBlocked() before showing a card)
//   - grades aren't a proposable field at all

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import { CURATOR_FIELDS, LEVELS, STYLES } from "../twin";

export interface SessionTurn {
  role: "student" | "tutor";
  text: string;
  /** Tutor turns: what the chat recorded about them (lean stand-in for the full text). */
  topic?: string | null;
  approach?: string | null;
  level?: string | null;
  check?: string | null;
  verdict?: string | null;
}

export interface CuratorRequest {
  courseId: string;
  courseTitle: string;
  turns: SessionTurn[];
  /** Relevant twin slice, as short text lines (built client-side). */
  twin: string;
  /** Human-readable list of fields the student set themselves. */
  locked: string[];
  /** The course's topic names (proposals must use one of them). */
  topics: string[];
}

const Proposal = z.object({
  field: z.enum(CURATOR_FIELDS),
  topic: z.string().nullable().describe("topic name for topic fields, else null"),
  value: z
    .string()
    .describe(`topic_level: ${LEVELS.join("|")}; approach_*: ${STYLES.join("|")}; doubt_phrasing: vague|precise|conceptual|procedural; weak/strong/recurring: the topic name`),
  evidence: z.string().describe("verbatim quote (5-30 words) from a STUDENT message"),
  confidence: z.number().describe("0..1"),
});
const Out = z.object({ proposals: z.array(Proposal) });
export type CuratorProposal = z.infer<typeof Proposal>;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export async function curate(req: CuratorRequest, onStatus?: StatusFn) {
  // Tutor turns are summarised (topic/level/approach/check), not sent in full:
  // the Curator only needs what was tried and how the student reacted.
  let lastApproach: string | null = null;
  const transcript = req.turns
    .map((t) => {
      if (t.role === "tutor") {
        lastApproach = t.approach ?? null;
        return `TUTOR: [explained ${t.topic ?? "?"} at ${t.level ?? "?"} level via ${t.approach ?? "?"}${t.check ? `; check question: "${t.check.slice(0, 120)}"` : ""}]`;
      }
      const tag = t.verdict ? ` (reply to check after a ${lastApproach ?? "?"} explanation, judged ${t.verdict})` : "";
      return `STUDENT${tag}: ${t.text.slice(0, 400)}`;
    })
    .join("\n");

  const system = [
    "You are the Twin Curator for Ahead, a study app. From one doubt-chat session, propose updates to the student's learning profile (their 'twin').",
    "Fields: topic_level (beginner/intermediate/advanced for a topic), weak_topic, strong_topic, recurring_confusion (same misunderstanding comes back), approach_worked / approach_failed (an explanation style that clearly helped / didn't), doubt_phrasing (how they phrase doubts).",
    "Approach signals: a check judged not_yet after approach X is evidence for approach_failed X; understood after approach Y is evidence for approach_worked Y. Level signals: repeated not_yet -> lower topic_level; clear understanding -> raise it (one step per session at most). Use weak/strong_topic only for clear, strong statements. recurring_confusion needs the same confusion at least twice in the session.",
    "Rules: every proposal needs a verbatim quote from a STUDENT line as evidence (never from the tutor). Propose nothing you can't back with a quote. Never touch locked fields. Don't repeat what the twin already says. Prefer 0-4 strong proposals over many weak ones. confidence reflects how clear the evidence is.",
  ].join("\n");
  const user = [
    `Course: ${req.courseTitle}`,
    `Current twin:\n${req.twin || "(empty)"}`,
    req.locked.length ? `Locked (set by the student, don't propose): ${req.locked.join("; ")}` : "",
    `Course topics (use these exact names for topic): ${req.topics.join("; ")}`,
    `Session:\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await extractJson({
    schema: Out,
    schemaName: "twin_curator",
    system,
    user,
    onStatus,
    model: process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b",
    reasoningEffort: "medium",
  });

  // Evidence must really be the student's words.
  const studentText = norm(req.turns.filter((t) => t.role === "student").map((t) => t.text).join(" \n "));
  // Topic fields must name a real course topic (mapped to its exact name).
  const canon = (x: string | null) => {
    if (!x) return null;
    const n = norm(x);
    return req.topics.find((t) => norm(t) === n) ?? req.topics.find((t) => n.length > 5 && (norm(t).includes(n) || n.includes(norm(t)))) ?? null;
  };
  const TOPIC_FIELDS = new Set(["topic_level", "weak_topic", "strong_topic", "recurring_confusion"]);
  const kept = res.data.proposals.flatMap((p): CuratorProposal[] => {
    const q = norm(p.evidence.replace(/^["'“”]+|["'“”]+$/g, ""));
    if (q.split(" ").length < 2 || !studentText.includes(q) || p.confidence < 0.5) return [];
    if (!TOPIC_FIELDS.has(p.field)) return [{ ...p, topic: null }];
    const topic = canon(p.topic ?? p.value);
    if (!topic) return [];
    return [{ ...p, topic, value: p.field === "topic_level" ? p.value : topic }];
  });
  return { proposals: kept.slice(0, 5), dropped: res.data.proposals.length - kept.length, model: res.model, source: res.source };
}
