// Tutor: writes one section at a time from the evidence of the approved plan, in the way the AI Twin says the student
// learns best (read-only), answers questions about it, and turns the session into notes (export_notes).
// It never publishes anything itself: every draft goes to the Verifier first.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { instructionLines, profileLines } from "../ai/chat";
import { COURSE } from "../course";
import { callTools } from "../llm";
import { injectedClaim } from "./failures";
import { modelFor, cleanCitations, evidenceBlock, evidenceFor, fail, Log, MAX_TOKENS, PASSAGE_WORDS, pick, resumeAt, ruling, runningTask, skip, smallModel, type Draft, type State } from "./state";
import { limits } from "./scope";
import { EXPORT } from "./tools";
import type { Evidence } from "./types";

function persona(s: State): string[] {
  const { slice } = s.student;
  return [
    `You are the Tutor of Ahead, for the university course "${COURSE.title}".`,
    "Teach ONLY from the numbered evidence. Put [n] right after every claim it supports, using the evidence numbers exactly as given. Leave out what the evidence doesn't cover; only if the student asked for exactly that, say in one sentence that the sources don't cover it. Never fill a gap from memory, not even what an abbreviation stands for. A Verifier checks every sentence against the evidence and removes what isn't in it: write short sentences with one fact each.",
    "Passages often mention several things (two protocols, two formats): say about each only what the passage says about that one. Call the student's own notes \"your notes\".",
    "(misheard: X) in a lecture passage marks a transcription error: use X and don't mention the error.",
    ...profileLines(slice && { ...slice, depth: s.goal?.depth ?? slice.depth }, s.goal?.topic ? [s.goal.topic] : [], []),
    ...instructionLines(slice),
  ];
}

/** Text with at least one valid citation; asked for a second time if the first answer has none. */
async function write(s: State, log: Log, user: string, evidence: Evidence[], format: string) {
  const system = [...persona(s), format].join("\n");
  const allowed = evidence.map((e) => e.n);
  for (let attempt = 0; ; attempt++) {
    const res = await callTools({
      system,
      user: attempt ? `${user}\n\nYour last answer cited nothing. Cite the evidence as [n].` : user,
      tools: [],
      choice: "auto",
      onStatus: log.status,
      ...modelFor("tutor"),
      temperature: 0.3,
      reasoningEffort: "low",
      maxTokens: MAX_TOKENS.section,
    });
    const { text, used } = cleanCitations(res.text, allowed);
    if (used.length) return { text, used, model: res.model, tokens: res.tokens };
    if (attempt) throw new Error("The evidence doesn't cover this section: no explanation could be backed with citations, so none was shown.");
  }
}

const marks = (ns: number[]) => ns.map((n) => `[${n}]`).join("");
/** Test only (INJECT_TUTOR_CLAIM): a false sentence in the first draft, to see what the Verifier does with it. */
function withInjection(log: Log, text: string, attempt: number) {
  const claim = attempt === 0 ? injectedClaim() : null;
  if (!claim) return text;
  log.step({ who: "tutor", type: "decision", text: `TEST: added to the draft with INJECT_TUTOR_CLAIM: "${claim}"` });
  return `${text}\n\n${claim}`;
}

export async function tutor(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  if (s.followUp) return answerFollowUp(s, log, s.followUp);
  const task = runningTask(s);
  const started = Date.now();
  try {
    if (task.kind === "export") return await requestExport(s, log);

    const { evidence, conflicts, topics } = evidenceFor(s, task, limits().evidence);
    if (!evidence.length) {
      log.step({ who: "tutor", type: "decision", text: "No evidence for this section: says so instead of teaching from memory.", taskId: task.id });
      log.say({ kind: "note", agent: "tutor", text: `There is nothing on "${task.title}" in the sources, so I won't make something up.` });
      return new Command({ goto: "planner", update: { ...skip(s, task, "No evidence to teach from"), trace: log.trace, feed: log.feed } });
    }
    const before = s.draft;
    log.status(`Tutor: ${before ? "rewriting" : "writing"} "${task.title}"…`);
    const taught = s.feed.filter((f) => f.kind === "section").map((f) => f.title);
    const gaps = topics.flatMap((t) => (t.gap ? [t.gap] : []));
    const user = [
      `Section to teach: ${task.title}\n${task.brief}`,
      taught.length ? `Already taught (don't repeat): ${taught.join("; ")}` : "",
      gaps.length ? `Missing from the student's notes, so explain it if the evidence covers it: ${gaps.join("; ")}` : "",
      conflicts.length ? `Contradictions between the sources: ${conflicts.map(ruling).join(" | ")}. Where the student chose one, teach that and say in one sentence, with both citations, that the other source differs.` : "",
      evidenceBlock(evidence, PASSAGE_WORDS),
      before && s.sentBack ? `Your last draft:\n${before.markdown}\n\nThe Verifier sent it back: ${s.sentBack}\nWrite it again with only what the evidence states.` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const { text, used, model, tokens } = await write(s, log, user, evidence, `Write the section in markdown, without a title and without a question at the end. Use short paragraphs and lists, no tables.${limits().short ? " Write at most 8 sentences." : ""}`);
    log.step({ who: "tutor", type: "decision", text: `${before ? "Rewrote" : "Drafted"} "${task.title}" from ${used.length} of ${evidence.length} passages ${marks(used)} → Verifier`, taskId: task.id, model, tokens, ms: Date.now() - started });
    const draft: Draft = { title: task.title, markdown: withInjection(log, text, before ? 1 : 0), evidence: evidence.map((e) => e.n), conflicts, attempt: before ? before.attempt + 1 : 0, kind: "section" };
    return new Command({ goto: "verifier", update: { draft, sentBack: null, trace: log.trace } });
  } catch (err) {
    const error = log.failed({ who: "tutor", taskId: task.id }, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  }
}

/** The model fills in the export_notes call; the student approves it before it runs. */
async function requestExport(s: State, log: Log): Promise<Command> {
  const task = runningTask(s);
  log.status("Tutor: preparing the notes…");
  const started = Date.now();
  const sections = s.feed.filter((f) => f.kind === "section").map((f) => f.title);
  const res = await callTools({
    system: "You are the Tutor of an AI study app. Carry out the task by calling the tool that does it.",
    user: `Goal of the session: ${s.plan!.goal}\nSections taught: ${sections.join("; ") || "none"}\nTask: ${task.title}\n${task.brief}`,
    tools: [EXPORT],
    choice: "required",
    onStatus: log.status,
    ...smallModel(), // a form to fill in
    reasoningEffort: "low",
    maxTokens: MAX_TOKENS.export,
  });
  const request = res.call!.args as z.infer<typeof EXPORT.schema>;
  log.step({ who: "tutor", type: "decision", text: `Wants to call ${EXPORT.name}: needs the student's approval`, args: request, taskId: task.id, model: res.model, tokens: res.tokens, ms: Date.now() - started });
  return new Command({ goto: "approve_export", update: { exportRequest: request, call: { agent: "tutor", name: EXPORT.name, args: request }, trace: log.trace } });
}

/** A question about the lesson, answered from the evidence at hand. The plan and the pause it interrupted stay as they are. */
async function answerFollowUp(s: State, log: Log, question: string): Promise<Command> {
  log.status("Tutor: answering your question…");
  const started = Date.now();
  const section = s.feed.findLast((f) => f.kind === "section");
  // The last section's passages first, then the rest of the topic map.
  const numbers = [...new Set([...(section?.citations ?? []), ...s.map.flatMap((t) => t.evidence)])].slice(0, limits().evidence);
  const evidence = pick(s, numbers);
  try {
    const user = [section ? `The section the student just read, "${section.title}":\n${section.markdown.slice(0, 900)}` : "", `The student asks: ${question}`, evidenceBlock(evidence, PASSAGE_WORDS)].filter(Boolean).join("\n\n");
    const { text, used, model, tokens } = await write(s, log, user, evidence, "Answer the question in at most 120 words.");
    log.step({ who: "tutor", type: "decision", text: `Drafted an answer to the question from ${marks(used)} → Verifier`, model, tokens, ms: Date.now() - started });
    const draft: Draft = { title: "Your question", markdown: withInjection(log, text, 0), evidence: numbers, conflicts: [], attempt: 1, kind: "answer" };
    return new Command({ goto: "verifier", update: { draft, followUp: null, trace: log.trace } });
  } catch (err) {
    log.failed({ who: "tutor" }, err);
    log.say({ kind: "note", agent: "tutor", text: "The sources we've gathered don't answer that. Ask me to add it to the plan and the agents will look it up." });
    return new Command({ goto: resumeAt(s), update: { followUp: null, pausedAt: null, trace: log.trace, feed: log.feed } });
  }
}
