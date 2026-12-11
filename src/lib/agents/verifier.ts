// Verifier: the only agent that publishes. It splits the Tutor's draft into sentences and looks for each one in the
// cited passages. A sentence only stays if the Verifier can quote the passage that says it, and plain code finds that
// quote there. The rest is removed and shown as removed; a draft that fails badly goes back to the Tutor once.
// It also checks claims the student asks about. What the course material can't settle goes to the Web Validator.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { callTools } from "../llm";
import { joinDraft, splitDraft } from "./draft";
import { addCheck } from "./plan";
import { modelFor, cleanCitations, evidenceBlock, fail, finish, Log, MAX_TOKENS, maySearch, PASSAGE_WORDS, pick, quoteFound, resumeAt, ruling, runningTask, statedIn, type Draft, type State } from "./state";
import { limits } from "./scope";
import { CALCULATE, calculate, KB_SEARCH, SUBMIT_CHECK, SUBMIT_VERDICTS } from "./tools";
import type { ClaimCheck, Evidence, Removed } from "./types";

/** A calculation, not just numbers: worth a call of the calculator. */
const ARITHMETIC = /\d[^.\n]{0,40}[×*/÷=+≈][^.\n]{0,40}\d/;

export async function verifier(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  return s.draft ? verifyDraft(s, log, s.draft) : checkClaim(s, log);
}

type Verdict = z.infer<typeof SUBMIT_VERDICTS.schema>["verdicts"][number];
/** The passage the Verifier named first. */
const byId = (evidence: Evidence[], id: number | null) => [...evidence].sort((a, b) => Number(b.n === id) - Number(a.n === id));

/** The verdict the code can stand behind: "supported" without a real quote is not supported. */
function confirmed(v: Verdict | undefined, sentence: string, evidence: Evidence[], calculated: string | null): Verdict {
  if (!v) return { s: 0, verdict: "unsupported", id: null, quote: null, why: "It wasn't confirmed by any passage.", check: null };
  if (v.verdict !== "supported") return v;
  const at = byId(evidence, v.id).find((e) => quoteFound(v.quote ?? "", e)) ?? evidence.find((e) => e.n === v.id && statedIn(sentence, e));
  if (at) return { ...v, id: at.n };
  // Or it is the result of a calculation the calculator confirmed.
  const numbers = (x: string): string[] => x.replace(/(?<=\d),(?=\d{3})/g, "").match(/\d+(?:\.\d+)?/g) ?? [];
  const results = calculated?.split("; ").flatMap((x) => numbers(x.split(" = ")[1] ?? "")) ?? [];
  if (numbers(v.quote ?? "").some((d) => results.includes(d))) return { ...v, id: null };
  return { ...v, verdict: "unsupported", why: "No passage says this: the quote given for it isn't in the sources." };
}

async function verifyDraft(s: State, log: Log, draft: Draft): Promise<Command> {
  const task = draft.kind === "section" ? runningTask(s) : null;
  const evidence = pick(s, draft.evidence);
  const sentences = splitDraft(draft.markdown);
  const mayCalculate = !s.calculated && ARITHMETIC.test(draft.markdown.replace(/\[\d+\]/g, ""));
  const started = Date.now();
  const meta = (res?: { model: string; tokens?: number }) => ({ who: "verifier" as const, taskId: task?.id ?? null, model: res?.model, tokens: res?.tokens, ms: Date.now() - started });
  try {
    log.status("Verifier: checking every sentence against the sources…");
    const system = [
      "You are the Verifier of an AI tutor. Judge each numbered sentence of a draft ONLY by the evidence passages, never by what you know yourself. Call exactly one tool.",
      "- supported: a passage states it. Give that passage's number as id and copy 4-15 words of it as quote. The passage has to say it about the SAME thing: what it says about another protocol, model or format mentioned nearby doesn't count. If any part of the sentence isn't in the evidence, it is unsupported.",
      "- contradicted: a passage says something else about the same thing (another number, another meaning of an abbreviation, two things called the same that are different). Say in `why` what the passage says.",
      "- unsupported: no passage says it, even if it is true, and even if the sentence carries a citation. Fill in `check` only for a definition, number or name that a student would learn by heart; never for opinions, reasons or benefits.",
      "- no_claim: only for transitions, questions, analogies marked as such, or statements about what the sources don't cover.",
      "A definition, a comparison (\"X is the same as Y\") or what an abbreviation stands for is always a claim. (misheard: X) marks a transcription error: X is what was said.",
      mayCalculate ? "If a sentence contains a calculation, call calculate first. A correct calculation from numbers in the evidence is supported: give the calculation as quote." : "",
    ]
      .filter(Boolean)
      .join("\n");
    const user = [
      draft.conflicts.length ? `The sources contradict each other: ${draft.conflicts.map(ruling).join(" | ")}. A sentence that follows this is supported.` : "",
      s.calculated ? `Calculated: ${s.calculated}` : "",
      `Draft "${draft.title}":\n${sentences.texts.map((t, i) => `${i + 1}. ${t}`).join("\n")}`,
      evidenceBlock(evidence, PASSAGE_WORDS),
    ]
      .filter(Boolean)
      .join("\n\n");
    const res = await callTools({ system, user, tools: [SUBMIT_VERDICTS, ...(mayCalculate ? [CALCULATE] : [])], closed: s.calculated ? [CALCULATE] : [], choice: "required", onStatus: log.status, ...modelFor("verifier"), reasoningEffort: "low", maxTokens: MAX_TOKENS.verdicts });
    const { name, args } = res.call!;
    if (name === CALCULATE.name) {
      const input = args as z.infer<typeof CALCULATE.schema>;
      log.step({ ...meta(res), type: "tool_call", tool: name, args: input, text: "Checks the arithmetic first" });
      const calculated = calculate(input);
      log.step({ who: "tool", type: "tool_result", tool: name, text: calculated, taskId: task?.id ?? null });
      return new Command({ goto: "verifier", update: { calculated, trace: log.trace } });
    }

    const { verdicts } = args as z.infer<typeof SUBMIT_VERDICTS.schema>;
    const judged = sentences.texts.map((text, i) => ({ n: i + 1, text, v: confirmed(verdicts.find((v) => v.s === i + 1), text, evidence, s.calculated) }));
    const bad = judged.filter((j) => j.v.verdict === "unsupported" || j.v.verdict === "contradicted");
    const good = judged.filter((j) => j.v.verdict === "supported");
    // A supported sentence without a citation gets the one the Verifier found.
    const texts = judged.map((j) => (j.v.verdict === "supported" && j.v.id !== null && !/\[\d+\]/.test(j.text) ? `${j.text} [${j.v.id}]` : j.text));
    const { text, used } = cleanCitations(joinDraft(sentences, texts, new Set(bad.map((j) => j.n))), draft.evidence);
    const plain = (x: string) => x.replace(/\s?\[\d+\]/g, "").replace(/\*\*/g, "").trim();
    const removed: Removed[] = bad.map((j) => ({ text: plain(j.text), verdict: j.v.verdict as Removed["verdict"], why: j.v.why ?? "No passage says this." }));
    log.step({
      ...meta(res),
      type: "tool_call",
      tool: name,
      args: { confirmed: good.length, no_claim: judged.length - good.length - bad.length, removed: removed.map((r) => `${r.verdict}: "${r.text}" (${r.why})`) },
      text: `${good.length} of ${good.length + bad.length} statements confirmed with a quote from the sources${bad.length ? `, ${bad.length} removed` : ""}`,
    });

    const failed = !used.length || !good.length;
    if (draft.attempt === 0 && (failed || bad.length > good.length)) {
      log.step({ who: "verifier", type: "decision", text: "Too little of the draft holds up: sends it back to the Tutor", taskId: task?.id ?? null });
      return new Command({ goto: "tutor", update: { calculated: null, sentBack: removed.map((r) => `"${r.text}": ${r.why}`).join("; ").slice(0, 1500), trace: log.trace } });
    }
    if (failed) {
      if (task) throw new Error("The Verifier couldn't confirm anything in this section, so it isn't shown.");
      log.say({ kind: "note", agent: "verifier", text: "The sources don't confirm an answer to that, so I'm not showing one. Ask for it to be checked on the web, or added to the plan." });
      return new Command({ goto: resumeAt(s), update: { draft: null, calculated: null, pausedAt: null, trace: log.trace, feed: log.feed } });
    }

    log.say({ kind: "section", title: draft.title, markdown: text, citations: used, conflicts: draft.conflicts.filter((c) => used.includes(c.a) || used.includes(c.b)), checked: good.length, removed });
    // A fact the Tutor wanted to teach that isn't in the sources: worth a look on the web, one at a time.
    const claim = bad.map((j) => (j.v.verdict === "unsupported" ? j.v.check?.trim() : null)).find(Boolean);
    // At most a few per session without the student asking for it.
    const webChecks = s.plan?.tasks.filter((t) => t.kind === "web_check").length ?? 0;
    const settled: Partial<State> = task ? { ...finish(s, task, `${good.length} statements confirmed${bad.length ? `, ${bad.length} removed` : ""}`), awaitProceed: true } : { draft: null, calculated: null };
    if (claim && webChecks < limits().webChecks) {
      log.step({ who: "verifier", type: "decision", text: `Not in the sources, but it matters: asks the Web Validator to check "${claim}"`, taskId: task?.id ?? null });
      return new Command({ goto: "planner", update: { ...settled, plan: addCheck(settled.plan ?? s.plan, "web_check", claim, task ? [task.id] : []), trace: log.trace, feed: log.feed } });
    }
    return new Command({ goto: task ? "planner" : resumeAt(s), update: { ...settled, ...(task ? {} : { pausedAt: null }), trace: log.trace, feed: log.feed } });
  } catch (err) {
    const error = log.failed(meta(), err);
    if (task) return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
    log.say({ kind: "note", agent: "verifier", text: "The answer couldn't be checked, so I'm not showing it. Please ask again." });
    return new Command({ goto: resumeAt(s), update: { draft: null, calculated: null, pausedAt: null, trace: log.trace, feed: log.feed } });
  }
}

/** A verdict that decides something needs a real quote; otherwise the claim stays open. */
export function settleClaim(claim: string, raw: z.infer<typeof SUBMIT_CHECK.schema>, evidence: Evidence[], by: ClaimCheck["by"]): ClaimCheck {
  const at = byId(evidence, raw.id).find((e) => quoteFound(raw.quote ?? "", e));
  const { text, used } = cleanCitations(raw.statement, evidence.map((e) => e.n));
  if (raw.verdict === "not_confirmed" || !at) return { claim, verdict: "not_confirmed", statement: raw.verdict === "not_confirmed" ? text : "No passage settles this.", citations: raw.verdict === "not_confirmed" ? used : [], by };
  return { claim, verdict: raw.verdict, statement: used.includes(at.n) ? text : `${text} [${at.n}]`, citations: [...new Set([...used, at.n])], by };
}

/** A claim of the student: looked up in the course material first. */
async function checkClaim(s: State, log: Log): Promise<Command> {
  const task = runningTask(s);
  const found = [...new Set(s.toolNotes.flatMap((x) => x.evidence))];
  const searches = s.toolNotes.length;
  const mayAgain = maySearch(s, limits().searches);
  const started = Date.now();
  try {
    log.status("Verifier: checking that against the course material…");
    const res = await callTools({
      system: [
        "You are the Verifier of an AI tutor. Check a claim or question of the student against the course material, never by what you know yourself. Call exactly one tool.",
        // Only what is possible on this turn: a tool that is mentioned but not offered gets called anyway.
        ...(searches
          ? [
              `Now: submit_claim_check. ${mayAgain ? "Only if the first search missed the subject: knowledge_base_search once more, with clearly different words." : "You have no searches left."}`,
              "supported or contradicted only if a passage states it directly. If the passages merely mention the subject, or a comparison of two things rests on a passage that doesn't name both of them, the verdict is not_confirmed: it is then checked on the web. Never conclude it yourself.",
            ]
          : ["Now: knowledge_base_search, for the subject of the claim."]),
      ].join("\n"),
      user: [`Claim or question: ${task.brief}`, s.toolNotes.length ? `Your searches so far:\n${s.toolNotes.map((x) => `- ${JSON.stringify(x.args)} → ${x.result}`).join("\n")}` : "You haven't searched yet.", found.length ? evidenceBlock(pick(s, found), PASSAGE_WORDS) : ""].filter(Boolean).join("\n\n"),
      tools: [...(searches ? [SUBMIT_CHECK] : []), ...(mayAgain ? [KB_SEARCH] : [])],
      closed: searches && !mayAgain ? [KB_SEARCH] : [],
      choice: "required",
      onStatus: log.status,
      ...modelFor("verifier"),
      reasoningEffort: "low",
      maxTokens: MAX_TOKENS.claim,
    });
    const { name, args } = res.call!;
    const meta = { who: "verifier" as const, taskId: task.id, model: res.model, tokens: res.tokens, ms: Date.now() - started };
    if (name === KB_SEARCH.name) {
      log.step({ ...meta, type: "decision", text: "Looks in the course material first" });
      return new Command({ goto: "tools", update: { call: { agent: "verifier", name, args: args as Record<string, unknown> }, trace: log.trace } });
    }
    const check = settleClaim(task.brief, args as z.infer<typeof SUBMIT_CHECK.schema>, pick(s, found), "verifier");
    log.step({ ...meta, type: "tool_call", tool: name, args: check, text: `${check.verdict.replace("_", " ")}: ${check.statement}` });
    if (check.verdict === "not_confirmed") {
      log.step({ who: "verifier", type: "decision", text: "The course material doesn't settle this: hands it to the Web Validator", taskId: task.id });
      const done = finish(s, task, "Not settled by the course material");
      return new Command({ goto: "planner", update: { ...done, plan: addCheck(done.plan!, "web_check", task.brief, [task.id], s.proposed?.plan.tasks.map((t) => t.id)), trace: log.trace } });
    }
    log.say({ kind: "check", check });
    return new Command({ goto: "planner", update: { ...finish(s, task, check.verdict), checks: [...s.checks, check], trace: log.trace, feed: log.feed } });
  } catch (err) {
    const error = log.failed({ who: "verifier", taskId: task.id }, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  }
}
