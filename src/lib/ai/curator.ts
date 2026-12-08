// Twin Curator agent: after a doubt-chat session (not per message), read the
// session + the relevant twin slice and propose evidence-backed twin updates.
// gpt-oss-20b (small job). The student accepts or rejects each proposal; only
// accepted ones change the twin (source "chat"). Rules, enforced in code:
//   - no update without a verbatim quote from the STUDENT's own messages
//   - never touch fields the student set themselves (they're sent as locked;
//     the client re-checks with proposalBlocked() before showing a card)

import { z } from "zod";
import { COURSE } from "../course";
import { extractJson, type StatusFn } from "../llm";
import { TOPIC_NAMES } from "../rag/courses";
import { CURATOR_FIELDS, DEPTHS, LEVELS, PHRASINGS, RULE_TAGS, STYLES, type ProposalDraft, type Rule } from "../twin";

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
  turns: SessionTurn[];
  /** Relevant twin slice, as short text lines (built client-side). */
  twin: string;
  /** Human-readable list of fields the student set themselves. */
  locked: string[];
  /** The student's current instructions to the tutor. */
  rules: Pick<Rule, "id" | "tag" | "text">[];
}

const Proposal = z.object({
  field: z.enum(CURATOR_FIELDS),
  topic: z.string().nullable().describe("topic name for topic fields, else null"),
  value: z
    .string()
    .describe(`topic_level: ${LEVELS.join("|")}; approach_* and preferred_style: ${STYLES.join("|")}; doubt_phrasing: ${PHRASINGS.join("|")}; answer_length: ${DEPTHS.join("|")}; math_comfort: 1|2|3|4|5; likes_code: yes|no; weak/strong/recurring: the topic name; rule_add and rule_change: the new rule, one short imperative to the tutor; rule_remove: empty`),
  evidence: z.string().describe("verbatim quote (5-30 words) from a STUDENT message"),
  confidence: z.number().describe("0..1"),
  rule_number: z.number().int().nullable().describe("rule_change and rule_remove: number of the existing instruction; else null"),
  rule_tag: z.enum(RULE_TAGS).nullable().describe("rule_add and rule_change: tag of the new rule; else null"),
});
const Out = z.object({ proposals: z.array(Proposal) });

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
    "Fields: topic_level (beginner/intermediate/advanced for a topic), weak_topic, strong_topic, recurring_confusion (same misunderstanding comes back), approach_worked / approach_failed (an explanation style that clearly helped / didn't), doubt_phrasing (how they phrase doubts), preferred_style (an explanation style they ask for or say they like), answer_length (they ask for shorter or longer answers), math_comfort (1 = avoids maths .. 5 = wants the maths), likes_code (they ask for code, or ask for none).",
    "Approach signals: a check judged not_yet after approach X is evidence for approach_failed X; understood after approach Y is evidence for approach_worked Y. Level signals: repeated not_yet -> lower topic_level; clear understanding -> raise it (one step per session at most). Use weak/strong_topic only for clear, strong statements. A topic that is not assessed yet can get any level the evidence supports. Use preferred_style, answer_length, math_comfort and likes_code only when the student says so or clearly asks for it. recurring_confusion needs the same confusion at least twice in the session.",
    'Instructions: the student also has numbered instructions that the tutor follows in every chat. When they state a standing wish about how the tutor should behave ("from now on, no maths", "stop giving analogies", "always show code"), propose rule_add, and no preference or approach field for the same wish. If it contradicts or overlaps an existing instruction, propose rule_change with that instruction\'s number and the full replacement text instead of adding a second one. If they only withdraw an instruction, propose rule_remove. A request about one answer ("explain this one without maths") is not an instruction. Tags: situation (who they are), explanation (how to explain), always, never.',
    "Rules: every proposal needs a verbatim quote from a STUDENT line as evidence (never from the tutor). Propose nothing you can't back with a quote. Never touch locked fields. Don't repeat what the twin already says. Prefer 0-4 strong proposals over many weak ones. confidence reflects how clear the evidence is.",
  ].join("\n");
  const user = [
    `Course: ${COURSE.title}`,
    `Current twin:\n${req.twin || "(empty)"}`,
    req.locked.length ? `Locked (set by the student, don't propose): ${req.locked.join("; ")}` : "",
    `Current instructions:\n${req.rules.map((r, i) => `${i + 1}. [${r.tag}] ${r.text.replace(/\s+/g, " ")}`).join("\n") || "(none)"}`,
    `Course topics (use these exact names for topic): ${TOPIC_NAMES.join("; ")}`,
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
    return TOPIC_NAMES.find((t) => norm(t) === n) ?? TOPIC_NAMES.find((t) => n.length > 5 && (norm(t).includes(n) || n.includes(norm(t)))) ?? null;
  };
  const TOPIC_FIELDS = new Set(["topic_level", "weak_topic", "strong_topic", "recurring_confusion"]);
  const changedRules = new Set<string>();
  const kept = res.data.proposals.flatMap(({ rule_number, rule_tag, ...p }): ProposalDraft[] => {
    const q = norm(p.evidence.replace(/^["'“”]+|["'“”]+$/g, ""));
    if (q.split(" ").length < 2 || !studentText.includes(q) || p.confidence < 0.5) return [];
    if (p.field === "rule_add") return p.value.trim() ? [{ ...p, topic: null, value: p.value.trim(), rule: { id: null, tag: rule_tag ?? "explanation", old: null } }] : [];
    if (p.field === "rule_change" || p.field === "rule_remove") {
      // It must point at a real instruction, and each instruction gets one proposal at most.
      const target = req.rules[(rule_number ?? 0) - 1];
      const value = p.field === "rule_remove" ? target?.text : p.value.trim();
      if (!target || !value || changedRules.has(target.id)) return [];
      changedRules.add(target.id);
      return [{ ...p, topic: null, value, rule: { id: target.id, tag: rule_tag ?? target.tag, old: target.text } }];
    }
    if (!TOPIC_FIELDS.has(p.field)) return [{ ...p, topic: null }];
    const topic = canon(p.topic ?? p.value);
    if (!topic) return [];
    return [{ ...p, topic, value: p.field === "topic_level" ? p.value : topic }];
  });
  return { proposals: kept.slice(0, 5), dropped: res.data.proposals.length - kept.length, model: res.model, source: res.source };
}
