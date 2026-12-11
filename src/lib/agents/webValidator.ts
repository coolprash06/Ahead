// Web Validator: checks one claim that the course material can't settle, or on which the sources contradict each other.
// It searches through an MCP server (mcp.ts) with whatever search tools that server offers, shows the student what it
// found, and judges the claim only by the results the student approved. If a tool fails, it tries another one.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { callTools } from "../llm";
import { mcpTools } from "./mcp";
import { modelFor, evidenceBlock, fail, finish, Log, MAX_TOKENS, pick, runningTask, skip, type State } from "./state";
import { SUBMIT_CHECK } from "./tools";
import type { ClaimCheck } from "./types";
import { settleClaim } from "./verifier";

const MAX_SEARCHES = 3;
const MAX_TOOL_FAILURES = 2;

export async function webValidator(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  const task = runningTask(s);
  const who = "web_validator" as const;
  const publish = (check: ClaimCheck, update: Partial<State>) => {
    log.say({ kind: "check", check });
    return new Command({ goto: "planner", update: { ...update, checks: [...s.checks, check], trace: log.trace, feed: log.feed } });
  };
  const open = (statement: string): ClaimCheck => ({ claim: task.brief, verdict: "not_confirmed", statement, citations: [], by: who });
  try {
    if (s.webRefused) {
      log.step({ who, type: "decision", text: "The student turned the web results down: none of them are used and the claim stays open", taskId: task.id });
      return publish(open("You turned the web results down, so this stays unconfirmed."), skip(s, task, "You turned the web results down"));
    }
    const approved = [...new Set(s.toolNotes.flatMap((x) => x.evidence))];
    const failures = s.toolNotes.filter((x) => x.failed);
    if (failures.length >= MAX_TOOL_FAILURES) throw new Error(`The web search isn't working: ${failures.at(-1)!.result}`);
    if (!approved.length && s.toolNotes.length >= MAX_SEARCHES) return publish(open("Nothing usable was found on the web."), finish(s, task, "Nothing found"));

    log.status(approved.length ? "Web Validator: judging the approved results…" : "Web Validator: connecting to the MCP server…");
    const tools = approved.length ? [SUBMIT_CHECK] : await mcpTools();
    // The search tools it has used stay known to the model, so that asking for one again can't break the judgement.
    const closed = approved.length ? (await mcpTools().catch(() => [])).filter((t) => s.toolNotes.some((x) => x.tool === t.name)) : [];
    if (!approved.length && !s.toolNotes.length) log.step({ who, type: "decision", text: `MCP server connected: it offers ${tools.map((t) => t.name).join(", ")}`, taskId: task.id });
    const conflict = s.conflicts.find((c) => c.choice === "web" && task.brief.includes(c.aClaim));
    const started = Date.now();
    const res = await callTools({
      system: [
        `You are the Web Validator of an AI tutor. You check one claim or question with a web search. ${approved.length ? `The search is done: call ${SUBMIT_CHECK.name}.` : "Call exactly one tool."}`,
        approved.length
          ? "The student approved the results below. Judge the claim ONLY by them: supported or contradicted if a result states it, else not_confirmed. For a question: supported, with the answer as the statement. Write the statement for the student, with [n] after what a result says."
          : "Search for the subject in neutral words (not the claim itself), so that results can also prove it wrong. Never include anything about the student. If a tool failed or found nothing, try another tool or other words.",
      ].join("\n"),
      user: [
        `Claim or question: ${task.brief}`,
        conflict ? "It comes from a contradiction between two course sources: say which side is right." : "",
        s.toolNotes.length ? `Your calls so far:\n${s.toolNotes.map((x) => `- ${x.tool}(${JSON.stringify(x.args)}) → ${x.result}`).join("\n")}` : "",
        approved.length ? evidenceBlock(pick(s, approved), 120) : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      tools,
      closed,
      choice: "required",
      onStatus: log.status,
      ...modelFor(who),
      reasoningEffort: "low",
      maxTokens: MAX_TOKENS.claim,
    });
    const { name, args } = res.call!;
    const meta = { who, taskId: task.id, model: res.model, tokens: res.tokens, ms: Date.now() - started };
    if (name !== SUBMIT_CHECK.name) {
      log.step({ ...meta, type: "decision", text: failures.length ? `${failures.at(-1)!.tool} failed: tries ${name} instead` : `Chose ${name}` });
      return new Command({ goto: "tools", update: { call: { agent: who, name, args: args as Record<string, unknown> }, trace: log.trace } });
    }
    const check = settleClaim(task.brief, args as z.infer<typeof SUBMIT_CHECK.schema>, pick(s, approved), who);
    log.step({ ...meta, type: "tool_call", tool: name, args: check, text: `${check.verdict.replace("_", " ")}: ${check.statement}` });
    return publish(check, finish(s, task, `${check.verdict.replace("_", " ")}, from approved web results`));
  } catch (err) {
    const error = log.failed({ who, taskId: task.id }, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  }
}
