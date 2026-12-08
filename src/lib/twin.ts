// The AI Twin: Ahead's model of how one student learns and where they stand on each topic.
//
// - Lives inside AppState (localStorage). Never stored on a server.
// - Starts empty. Where each field came from is tracked in `sources`:
//     "you"    the student said it (their instructions or the Your Twin page)
//     "chat"   proposed by the Twin Curator from a doubt-chat session and
//              accepted by the student ("inferred from chat")
//   Topic levels and approaches are also learned from check-question answers and repeated doubts.
// - Features never send the whole twin to the LLM: they send a slice with only
//   the fields they need (doubtSlice, curatorContext, summaryContext). That
//   slice is the only twin data that leaves the browser (in that one request).

import { TOPIC_NAMES } from "./rag/courses";

export const STYLES = ["analogy", "example", "step-by-step", "visual", "formal", "code"] as const;
export type ExplanationStyle = (typeof STYLES)[number];
export const STYLE_LABEL: Record<ExplanationStyle, string> = {
  analogy: "analogies",
  example: "worked examples",
  "step-by-step": "step-by-step walkthroughs",
  visual: "visual descriptions",
  formal: "formal definitions",
  code: "code snippets",
};
export const DEPTHS = ["short", "detailed"] as const;
export type Depth = (typeof DEPTHS)[number];
export const LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type Level = (typeof LEVELS)[number];
export const PHRASINGS = ["vague", "precise", "conceptual", "procedural"] as const;
export type Phrasing = (typeof PHRASINGS)[number];
export type Source = "you" | "chat";
export type CheckVerdict = "understood" | "partly" | "not_yet";
type ApproachVerdict = "worked" | "failed";

export const RULE_TAGS = ["situation", "explanation", "always", "never"] as const;
export type RuleTag = (typeof RULE_TAGS)[number];
/** One thing the student told the tutor to do. */
export interface Rule {
  id: string;
  tag: RuleTag;
  text: string;
  /** The student's words it came from; null if they typed the rule themselves. */
  quote: string | null;
}
export type RuleDraft = Omit<Rule, "id">;

/** Custom instructions. The rules are sent with every chat message, so they are capped. */
export interface Instructions {
  rawText: string;
  rules: Rule[];
  updatedAt: string | null;
}
export const MAX_RULES = 20;
/** All rules together, and the text they are written from (so it can always be kept as a single rule). */
export const MAX_RULES_CHARS = 1500;

/** What Ahead knows about one topic, keyed by topic name in Twin.topics. */
export interface TopicState {
  /** Set by the student or an accepted Curator proposal; otherwise estimated (topicLevel()). */
  level: Level | null;
  /** Answers to the chat's check questions on this topic. */
  checks: Record<CheckVerdict, number>;
  /** Last question or check answer on it (ISO time), null if none yet. */
  lastAt: string | null;
}

export const CURATOR_FIELDS = [
  "topic_level",
  "weak_topic",
  "strong_topic",
  "recurring_confusion",
  "approach_worked",
  "approach_failed",
  "doubt_phrasing",
  "preferred_style",
  "answer_length",
  "math_comfort",
  "likes_code",
  "rule_add",
  "rule_change",
  "rule_remove",
] as const;
export type CuratorField = (typeof CURATOR_FIELDS)[number];

/** A Twin Curator suggestion waiting for Accept / Reject. */
export interface TwinProposal {
  id: string;
  field: CuratorField;
  /** Topic it is about (levels, weak/strong, confusions); null for student-wide fields. */
  topic: string | null;
  value: string;
  evidence: string;
  confidence: number;
  at: string;
  /** rule_* only. `id` and `old` are the existing rule it changes or removes (null for rule_add). */
  rule?: { id: string | null; tag: RuleTag; old: string | null };
}

export interface CuratorEvent extends TwinProposal {
  outcome: "accepted" | "rejected";
  decidedAt: string;
}

export interface DoubtEntry {
  at: string; // ISO timestamp
  topic: string;
  question: string;
}

/** How the student likes to learn. null / [] = not known yet. */
export interface Learning {
  styles: ExplanationStyle[];
  depth: Depth | null;
  /** 1..5 */
  mathComfort: number | null;
  prefersCode: boolean | null;
}

export interface Twin {
  updatedAt: string;
  instructions: Instructions;
  learning: Learning;
  /** Accepted weak/strong spots from chats; both feed topicLevel(). */
  course: { weakTopics: string[]; strongTopics: string[] };
  doubts: {
    log: DoubtEntry[];
    phrasing: Phrasing | null;
    /** Topics asked about RECURRING_AT+ times, or accepted from the Curator: treated as weak topics. */
    recurringConfusions: string[];
  };
  /** Per-topic understanding, keyed by topic name. */
  topics: Record<string, TopicState>;
  /** Which explanation approaches landed (check passed) or failed in chats. */
  approaches: Record<ApproachVerdict, Partial<Record<ExplanationStyle, number>>>;
  /** Approaches the student said work / don't work for them: these beat the chat's counts. */
  approachPins: Partial<Record<ExplanationStyle, ApproachVerdict>>;
  /** Twin Curator proposals not yet accepted or rejected. */
  pending: TwinProposal[];
  /** Accepted / rejected Twin Curator proposals, newest last: the "What Ahead has learned" timeline. */
  history: CuratorEvent[];
  /** Provenance per field path, e.g. "learning.depth" -> "you". */
  sources: Record<string, Source>;
  /** Field paths the student edited on the Your Twin page (-> ISO time). Shown as "set by you"; never overwritten. */
  edited: Record<string, string>;
  /** One-sentence AI summary of the student, cached until the student refreshes it. */
  summary: { text: string; at: string } | null;
  /** Papers the student marked "discussed in detail in class" (paper slugs). Others: abstract only. */
  detailedPapers: string[];
}

const DOUBT_LOG_MAX = 50;
const HISTORY_MAX = 60;
const RECURRING_AT = 3;

const now = () => new Date().toISOString();

export function emptyTwin(): Twin {
  return {
    updatedAt: now(),
    instructions: { rawText: "", rules: [], updatedAt: null },
    learning: { styles: [], depth: null, mathComfort: null, prefersCode: null },
    course: { weakTopics: [], strongTopics: [] },
    doubts: { log: [], phrasing: null, recurringConfusions: [] },
    topics: {},
    approaches: { worked: {}, failed: {} },
    approachPins: {},
    pending: [],
    history: [],
    sources: {},
    edited: {},
    summary: null,
    detailedPapers: [],
  };
}

const answered = (v: Learning[keyof Learning]) => v !== null && !(Array.isArray(v) && v.length === 0);

// ---------------- custom instructions ----------------

export const rulesChars = (rules: Pick<Rule, "text">[]) => rules.reduce((n, r) => n + r.text.length, 0);
export const rulesFit = (rules: Pick<Rule, "text">[]) => rules.length <= MAX_RULES && rulesChars(rules) <= MAX_RULES_CHARS;

/** The rules that fit in the cap, in order. */
export function capRules<R extends Pick<Rule, "text">>(rules: R[]): R[] {
  return rules.reduce<R[]>((kept, r) => (rulesFit([...kept, r]) ? [...kept, r] : kept), []);
}

/** Why `text` can't be added to the rules (or replace rule `id`), or null if it can. */
export function ruleProblem(rules: Rule[], text: string, id: string | null = null): string | null {
  const x = text.trim();
  if (!x) return "Write the rule first.";
  const others = rules.filter((r) => r.id !== id);
  if (others.some((r) => r.text.toLowerCase() === x.toLowerCase())) return "You already have this rule.";
  if (others.length >= MAX_RULES) return `You can have up to ${MAX_RULES} rules. Delete one first.`;
  const over = rulesChars(others) + x.length - MAX_RULES_CHARS;
  return over > 0 ? `${over} characters too long: all rules together can have ${MAX_RULES_CHARS}.` : null;
}

/** Save confirmed instructions. Preferences stated in them count as said by the student; the others stay as they are. */
export function saveInstructions(t: Twin, rawText: string, rules: Rule[], stated: Partial<Learning>): Twin {
  const at = now();
  const sources = { ...t.sources };
  const edited = { ...t.edited };
  for (const key of Object.keys(stated)) {
    sources[`learning.${key}`] = "you";
    delete edited[`learning.${key}`];
  }
  return { ...t, instructions: { rawText, rules, updatedAt: at }, learning: { ...t.learning, ...stated }, sources, edited, updatedAt: at };
}

export function editRules(t: Twin, rules: Rule[]): Twin {
  const at = now();
  return { ...t, instructions: { ...t.instructions, rules, updatedAt: at }, updatedAt: at };
}

// ---------------- topic understanding + chat outcomes ----------------

/** Topic label for doubts that no course topic clearly covers: logged, never counted toward a topic. */
export const UNMATCHED = "unmatched";

const levelPath = (topic: string) => `topics.${topic}.level`;
const topicState = (t: Twin, topic: string): TopicState => t.topics[topic] ?? { level: null, checks: { understood: 0, partly: 0, not_yet: 0 }, lastAt: null };

/** The student asked a new question. */
export function logDoubt(t: Twin, d: Omit<DoubtEntry, "at">): Twin {
  const at = now();
  const log = [...t.doubts.log, { ...d, at }].slice(-DOUBT_LOG_MAX);
  if (d.topic === UNMATCHED) return { ...t, doubts: { ...t.doubts, log }, updatedAt: at };
  const recurs = log.filter((x) => x.topic === d.topic).length >= RECURRING_AT;
  return {
    ...t,
    doubts: { ...t.doubts, log, recurringConfusions: recurs ? [...new Set([...t.doubts.recurringConfusions, d.topic])] : t.doubts.recurringConfusions },
    topics: { ...t.topics, [d.topic]: { ...topicState(t, d.topic), lastAt: at } },
    updatedAt: at,
  };
}

/** A check question was judged: count it on the topic and on the approach used. */
export function recordCheck(t: Twin, topic: string, verdict: CheckVerdict, approach: ExplanationStyle | null): Twin {
  const at = now();
  const prev = topicState(t, topic);
  const next: Twin = { ...t, topics: { ...t.topics, [topic]: { ...prev, checks: { ...prev.checks, [verdict]: prev.checks[verdict] + 1 }, lastAt: at } }, updatedAt: at };
  if (!approach || verdict === "partly") return next;
  return { ...next, approaches: countApproach(t, verdict === "understood" ? "worked" : "failed", approach, 1) };
}

/** Mark a paper as discussed in detail in class (its full text becomes searchable) or back to abstract-only. */
export function setPaperDetailed(t: Twin, paper: string, detailed: boolean): Twin {
  const others = t.detailedPapers.filter((p) => p !== paper);
  return { ...t, detailedPapers: detailed ? [...others, paper] : others };
}

export interface LevelEstimate {
  /** null = not assessed yet. */
  level: Level | null;
  why: string;
  /** Source tag for the Your Twin page. */
  tag: SourceTag;
}

/**
 * Understanding level for one topic. A level the student set (or accepted
 * from the Curator) wins; otherwise it is estimated, in order, from: accepted
 * weak spots, repeated doubts, accepted strong spots, check-question results.
 * With none of those it is not assessed.
 */
export function topicLevel(t: Twin, topic: string): LevelEstimate {
  const { level, checks: c } = topicState(t, topic);
  if (level) {
    const tag = sourceTag(t, levelPath(topic));
    return { level, why: tag === "set by you" ? "You set this level." : "Learned from a chat session (you accepted it).", tag };
  }
  if (t.course.weakTopics.includes(topic)) return { level: "beginner", why: "A chat session showed it's a weak spot (you accepted it).", tag: "inferred from chat" };
  if (recurringTopics(t).includes(topic)) {
    const chat = t.sources[`doubts.recurringConfusions.${topic}`] === "chat";
    return { level: "beginner", why: "You keep coming back to it with questions.", tag: chat ? "inferred from chat" : "learned from usage" };
  }
  const usage = (l: Level, why: string): LevelEstimate => ({ level: l, why, tag: "learned from usage" });
  // One miss is enough only when there is nothing better on the topic.
  if (c.not_yet > c.understood && (c.not_yet >= 2 || c.partly === 0)) return usage("beginner", `${c.not_yet} check question${c.not_yet === 1 ? " on it hasn't" : "s on it haven't"} landed yet.`);
  if (t.course.strongTopics.includes(topic)) return { level: "advanced", why: "A chat session showed you've got it (you accepted it).", tag: "inferred from chat" };
  if (c.understood >= 3 && c.not_yet === 0) return usage("advanced", `You got ${c.understood} check questions on it right.`);
  if (c.understood + c.partly + c.not_yet > 0) return usage("intermediate", `Check questions so far: ${c.understood} right, ${c.partly} partly, ${c.not_yet} not yet.`);
  return { level: null, why: "No check questions answered on it yet.", tag: "not known yet" };
}

/** Topics that keep coming back. Repeated questions stop counting once the check answers on that topic mostly land. */
export function recurringTopics(t: Twin): string[] {
  return t.doubts.recurringConfusions.filter((n) => {
    const { understood, not_yet } = topicState(t, n).checks;
    return t.sources[`doubts.recurringConfusions.${n}`] === "chat" || understood <= not_yet;
  });
}

/** Topics at beginner level, plus the ones that keep coming up in doubts (unless the student set their level). */
export function weakTopics(t: Twin): string[] {
  const recurring = recurringTopics(t);
  return TOPIC_NAMES.filter((n) => topicLevel(t, n).level === "beginner" || (recurring.includes(n) && t.sources[levelPath(n)] !== "you"));
}

export function strongTopics(t: Twin): string[] {
  const weak = weakTopics(t);
  return TOPIC_NAMES.filter((n) => topicLevel(t, n).level === "advanced" && !weak.includes(n));
}

/** Topics the student has asked about or answered checks on, most recent first. */
export function recentTopics(t: Twin): string[] {
  const at = (n: string) => t.topics[n]?.lastAt ?? "";
  return TOPIC_NAMES.filter(at).sort((a, b) => at(b).localeCompare(at(a)));
}

function countApproach(t: Twin, verdict: ApproachVerdict, style: ExplanationStyle, by: number): Twin["approaches"] {
  const counts = t.approaches[verdict];
  return { ...t.approaches, [verdict]: { ...counts, [style]: (counts[style] ?? 0) + by } };
}

/** Approaches that landed more often than they failed, and vice versa. What the student pinned beats the counts. */
export function approachSummary(t: Twin): Record<ApproachVerdict, ExplanationStyle[]> {
  const verdictOf = (a: ExplanationStyle): ApproachVerdict | null => {
    const w = t.approaches.worked[a] ?? 0;
    const f = t.approaches.failed[a] ?? 0;
    return t.approachPins[a] ?? (w > f ? "worked" : f > w ? "failed" : null);
  };
  return { worked: STYLES.filter((a) => verdictOf(a) === "worked"), failed: STYLES.filter((a) => verdictOf(a) === "failed") };
}

/**
 * Structured twin slice for the doubt chat. The server renders only the lines
 * that matter once retrieval knows the topic (ai/chat.ts), so the prompt
 * carries just the retrieved topics' levels.
 */
export interface DoubtSlice extends Learning {
  /** The student's instructions to the tutor. */
  rules: Pick<Rule, "tag" | "text">[];
  weak: string[];
  strong: string[];
  /** topic -> level, for the topics assessed so far. */
  levels: Record<string, Level>;
  worked: ExplanationStyle[];
  failed: ExplanationStyle[];
}

export function doubtSlice(t: Twin): DoubtSlice {
  const levels: Record<string, Level> = {};
  for (const n of TOPIC_NAMES) {
    const { level } = topicLevel(t, n);
    if (level) levels[n] = level;
  }
  return { ...t.learning, rules: t.instructions.rules.map(({ tag, text }) => ({ tag, text })), weak: weakTopics(t), strong: strongTopics(t), levels, ...approachSummary(t) };
}

// ---------------- Twin Curator proposals ----------------

export type ProposalDraft = Omit<TwinProposal, "id" | "at">;

/** Learning preference a proposal would set, or null if it isn't about one or its value is invalid. */
function learningChange(t: Twin, p: ProposalDraft): { key: keyof Learning; learning: Learning } | null {
  const l = t.learning;
  const v = p.value.trim().toLowerCase();
  switch (p.field) {
    case "preferred_style": {
      const style = STYLES.find((x) => x === v);
      return style ? { key: "styles", learning: { ...l, styles: l.styles.includes(style) ? l.styles : [...l.styles, style] } } : null;
    }
    case "answer_length": {
      const depth = DEPTHS.find((x) => x === v);
      return depth ? { key: "depth", learning: { ...l, depth } } : null;
    }
    case "math_comfort":
      return /^[1-5]$/.test(v) ? { key: "mathComfort", learning: { ...l, mathComfort: Number(v) } } : null;
    case "likes_code":
      return v === "yes" || v === "no" ? { key: "prefersCode", learning: { ...l, prefersCode: v === "yes" } } : null;
    default:
      return null;
  }
}

/** Why a proposal can't be applied (field the student set, no-op, invalid value), or null if it can. */
export function proposalBlocked(t: Twin, p: ProposalDraft): string | null {
  switch (p.field) {
    case "topic_level":
      if (!p.topic || !(LEVELS as readonly string[]).includes(p.value)) return "invalid";
      if (t.sources[levelPath(p.topic)] === "you") return "you set this level";
      return topicLevel(t, p.topic).level === p.value ? "no change" : null;
    case "weak_topic":
    case "strong_topic":
      if (!p.topic) return "invalid";
      if (t.sources[levelPath(p.topic)] === "you") return "you set this level";
      return topicLevel(t, p.topic).level === (p.field === "weak_topic" ? "beginner" : "advanced") ? "no change" : null;
    case "recurring_confusion":
      if (!p.topic) return "invalid";
      return recurringTopics(t).includes(p.topic) ? "already recorded" : null;
    case "approach_worked":
    case "approach_failed":
      if (!(STYLES as readonly string[]).includes(p.value)) return "invalid";
      return t.approachPins[p.value as ExplanationStyle] ? "you set this" : null;
    case "doubt_phrasing":
      if (!(PHRASINGS as readonly string[]).includes(p.value)) return "invalid";
      if (t.sources["doubts.phrasing"] === "you") return "you set this";
      return t.doubts.phrasing === p.value ? "no change" : null;
    case "preferred_style":
    case "answer_length":
    case "math_comfort":
    case "likes_code": {
      const change = learningChange(t, p);
      if (!change) return "invalid";
      if (t.sources[`learning.${change.key}`] === "you") return "you set this";
      return JSON.stringify(change.learning) === JSON.stringify(t.learning) ? "no change" : null;
    }
    case "rule_add":
      return p.rule ? ruleProblem(t.instructions.rules, p.value) : "invalid";
    case "rule_change":
    case "rule_remove": {
      const target = t.instructions.rules.find((r) => r.id === p.rule?.id);
      if (!target) return "that rule is gone";
      if (target.text !== p.rule?.old) return "you changed this rule since";
      if (p.field === "rule_remove") return null;
      return target.text === p.value ? "no change" : ruleProblem(t.instructions.rules, p.value, target.id);
    }
  }
}

/** Apply an accepted proposal. Anything the student set themselves is never changed. */
export function applyProposal(t: Twin, p: TwinProposal): Twin {
  const pending = t.pending.filter((x) => x.id !== p.id);
  if (proposalBlocked(t, p)) return { ...t, pending };
  const at = now();
  const history = [...t.history, { ...p, outcome: "accepted" as const, decidedAt: at }].slice(-HISTORY_MAX);
  const base: Twin = { ...t, pending, history, updatedAt: at };
  const fromChat = (path: string): Twin["sources"] => ({ ...t.sources, [path]: "chat" });
  const topic = p.topic ?? "";
  switch (p.field) {
    case "topic_level":
      return { ...base, topics: { ...t.topics, [topic]: { ...topicState(t, topic), level: p.value as Level } }, sources: fromChat(levelPath(topic)) };
    case "weak_topic":
    case "strong_topic": {
      // The newest evidence wins: it replaces an earlier chat-set level and the opposite list entry.
      const without = (list: string[]) => list.filter((x) => x !== topic);
      const weak = without(t.course.weakTopics);
      const strong = without(t.course.strongTopics);
      const isWeak = p.field === "weak_topic";
      return {
        ...base,
        course: { weakTopics: isWeak ? [...weak, topic] : weak, strongTopics: isWeak ? strong : [...strong, topic] },
        doubts: isWeak ? t.doubts : { ...t.doubts, recurringConfusions: without(t.doubts.recurringConfusions) },
        topics: { ...t.topics, [topic]: { ...topicState(t, topic), level: null } },
      };
    }
    case "recurring_confusion":
      return { ...base, doubts: { ...t.doubts, recurringConfusions: [...new Set([...t.doubts.recurringConfusions, topic])] }, sources: fromChat(`doubts.recurringConfusions.${topic}`) };
    case "approach_worked":
    case "approach_failed": {
      const verdict = p.field === "approach_worked" ? "worked" : "failed";
      return { ...base, approaches: countApproach(t, verdict, p.value as ExplanationStyle, 2), sources: fromChat(`approaches.${verdict}.${p.value}`) };
    }
    case "doubt_phrasing":
      return { ...base, doubts: { ...t.doubts, phrasing: p.value as Phrasing }, sources: fromChat("doubts.phrasing") };
    case "preferred_style":
    case "answer_length":
    case "math_comfort":
    case "likes_code": {
      const { key, learning } = learningChange(t, p)!;
      return { ...base, learning, sources: fromChat(`learning.${key}`) };
    }
    case "rule_add":
    case "rule_change":
    case "rule_remove": {
      const { id, tag } = p.rule!;
      const { rules } = t.instructions;
      const rule: Rule = { id: id ?? p.id, tag, text: p.value.trim(), quote: p.evidence };
      const next = p.field === "rule_add" ? [...rules, rule] : p.field === "rule_change" ? rules.map((r) => (r.id === id ? rule : r)) : rules.filter((r) => r.id !== id);
      return { ...base, instructions: { ...t.instructions, rules: next, updatedAt: at } };
    }
  }
}

export function rejectProposal(t: Twin, id: string): Twin {
  const p = t.pending.find((x) => x.id === id);
  const history = p ? [...t.history, { ...p, outcome: "rejected" as const, decidedAt: now() }].slice(-HISTORY_MAX) : t.history;
  return { ...t, history, pending: t.pending.filter((x) => x.id !== id) };
}

/** Curator field for each "How you learn" path, to tell it what is locked. */
const LEARNING_FIELDS: Record<string, CuratorField> = {
  "learning.styles": "preferred_style",
  "learning.depth": "answer_length",
  "learning.mathComfort": "math_comfort",
  "learning.prefersCode": "likes_code",
  "doubts.phrasing": "doubt_phrasing",
};

/** "Learns via …" facts that are known, one per line. */
function learningLines(t: Twin): string[] {
  const { styles, depth, mathComfort, prefersCode } = t.learning;
  return [
    styles.length ? `Preferred styles: ${styles.join(", ")}.` : "",
    depth ? `Answer length: ${depth}.` : "",
    mathComfort ? `Comfort with maths: ${mathComfort}/5.` : "",
    prefersCode !== null ? `Likes code snippets: ${prefersCode ? "yes" : "no"}.` : "",
  ].filter(Boolean);
}

/** Twin slice for the Curator: only the fields it may propose, for the topics discussed, plus what's locked. */
export function curatorContext(t: Twin, topics: string[]): { twin: string; locked: string[] } {
  const a = approachSummary(t);
  const { phrasing } = t.doubts;
  const recurring = recurringTopics(t);
  const lines = [
    `Levels: ${topics.map((x) => `${x}: ${topicLevel(t, x).level ?? "not assessed"}`).join("; ") || "none yet"}.`,
    recurring.length ? `Recurring confusions: ${recurring.join("; ")}.` : "",
    ...learningLines(t),
    `Approaches that worked: ${a.worked.join(", ") || "-"}. Failed: ${a.failed.join(", ") || "-"}.`,
    phrasing ? `Doubt phrasing: ${phrasing}.` : "",
  ].filter(Boolean);
  const locked = [
    ...topics.filter((x) => t.sources[levelPath(x)] === "you").map((x) => `level of ${x}`),
    ...Object.entries(LEARNING_FIELDS).flatMap(([path, field]) => (t.sources[path] === "you" ? [field] : [])),
  ];
  return { twin: lines.join("\n"), locked };
}

/** Plain-English line for a Curator proposal (cards on the Study page, timeline on Your Twin). */
export function describeProposal(p: Pick<TwinProposal, "field" | "topic" | "value" | "rule">): string {
  const style = STYLE_LABEL[p.value as ExplanationStyle] ?? p.value;
  switch (p.field) {
    case "topic_level":
      return `You're at ${p.value} level on ${p.topic}.`;
    case "weak_topic":
      return `${p.topic} is a weak spot for you.`;
    case "strong_topic":
      return `You've got a good handle on ${p.topic}.`;
    case "recurring_confusion":
      return `${p.topic} keeps tripping you up.`;
    case "approach_worked":
      return `Explanations using ${style} work well for you.`;
    case "approach_failed":
      return `Explanations using ${style} don't land for you.`;
    case "doubt_phrasing":
      return `Your questions tend to be ${p.value}.`;
    case "preferred_style":
      return `You like explanations that use ${style}.`;
    case "answer_length":
      return `You prefer ${p.value} answers.`;
    case "math_comfort":
      return `Your comfort with maths is about ${p.value}/5.`;
    case "likes_code":
      return p.value === "yes" ? "You like code snippets." : "You'd rather not have code snippets.";
    case "rule_add":
      return `Add to your instructions: “${p.value}”`;
    case "rule_change":
      return `Change your instruction “${p.rule?.old}” to “${p.value}”`;
    case "rule_remove":
      return `Remove your instruction “${p.value}”`;
  }
}

// ---------------- student edits (Your Twin page) ----------------

/** Provenance after the student sets a field, or (known = false) clears it so Ahead can learn it again. */
function stamp(t: Twin, path: string, known = true): Pick<Twin, "sources" | "edited" | "updatedAt"> {
  const at = now();
  if (known) return { sources: { ...t.sources, [path]: "you" }, edited: { ...t.edited, [path]: at }, updatedAt: at };
  const without = <V,>(rec: Record<string, V>) => Object.fromEntries(Object.entries(rec).filter(([k]) => k !== path));
  return { sources: without(t.sources), edited: without(t.edited), updatedAt: at };
}

export function editLearning<K extends keyof Learning>(t: Twin, key: K, value: Learning[K]): Twin {
  return { ...t, learning: { ...t.learning, [key]: value }, ...stamp(t, `learning.${key}`, answered(value)) };
}

export function editPhrasing(t: Twin, phrasing: Phrasing | null): Twin {
  return { ...t, doubts: { ...t.doubts, phrasing }, ...stamp(t, "doubts.phrasing", phrasing !== null) };
}

/** Set (or, with null, clear back to the estimate) the level of one topic. */
export function editTopicLevel(t: Twin, topic: string, level: Level | null): Twin {
  return { ...t, topics: { ...t.topics, [topic]: { ...topicState(t, topic), level } }, ...stamp(t, levelPath(topic), level !== null) };
}

/** The student says an approach works / doesn't work for them (null = go back to what the chats show). */
export function editApproach(t: Twin, style: ExplanationStyle, verdict: ApproachVerdict | null): Twin {
  const approachPins = { ...t.approachPins };
  if (verdict) approachPins[style] = verdict;
  else delete approachPins[style];
  return { ...t, approachPins, updatedAt: now() };
}

/** What the Your Twin page shows as the source tag of a field. */
export type SourceTag = "set by you" | "you told us" | "inferred from chat" | "learned from usage" | "not known yet";
export function sourceTag(t: Twin, path: string): SourceTag {
  if (t.edited[path]) return "set by you";
  const s = t.sources[path];
  return s === "you" ? "you told us" : s === "chat" ? "inferred from chat" : "not known yet";
}

// ---------------- summary ----------------

/** Compact profile for the one-sentence AI summary; "" while nothing is known about the student. */
export function summaryContext(t: Twin): string {
  const a = approachSummary(t);
  const strong = strongTopics(t);
  const weak = weakTopics(t);
  const { rules } = t.instructions;
  return [
    rules.length ? `Told their tutor: ${rules.map((r) => r.text).join(" ").slice(0, 400)}` : "",
    ...learningLines(t),
    a.worked.length ? `Explanations that worked: ${a.worked.join(", ")}.` : "",
    a.failed.length ? `Explanations that didn't: ${a.failed.join(", ")}.` : "",
    strong.length ? `Strong in: ${strong.slice(0, 5).join("; ")}.` : "",
    weak.length ? `Struggling with: ${weak.slice(0, 5).join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Summary sentence without the AI (before the first one is generated, or if it fails). */
export function fallbackSummary(t: Twin): string {
  const best = approachSummary(t).worked[0] ?? t.learning.styles[0];
  const strong = strongTopics(t)[0];
  const weak = weakTopics(t)[0];
  const { depth } = t.learning;
  const parts = [best && `learns best through ${STYLE_LABEL[best]}`, depth && `prefers ${depth} answers`, strong && `strong in ${strong}`, weak && `struggling with ${weak}`].filter((x): x is string => !!x);
  if (!parts.length && t.instructions.rules.length) return "Ahead follows your instructions, and learns more about you as you ask questions.";
  if (!parts.length) return "Nothing known yet. Ask a few questions and Ahead will learn how you learn.";
  const line = parts.join(", ");
  return `${line[0]!.toUpperCase()}${line.slice(1)}.`;
}
