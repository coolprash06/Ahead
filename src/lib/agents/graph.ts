// The agent graph (LangGraph): the Planner hands tasks to six specialised agents, which read and write the shared
// state; the tools they call; and the points where the graph stops and waits for the student. Every pause is a node
// of its own, because LangGraph runs a node again from the top when it resumes: nothing expensive may come before
// an interrupt().

import { Command, interrupt, MemorySaver, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { classAnalyst } from "./classAnalyst";
import { matcher } from "./matcher";
import { callMcpTool } from "./mcp";
import { addCheck, diffPlans, dropTasks, isCheck } from "./plan";
import { planner } from "./planner";
import { resourceAnalyst } from "./resourceAnalyst";
import { addEvidence, AgentState, CLEAR_TASK, fail, finish, Log, runningTask, skip, type PauseNode, type State, type ToolNote } from "./state";
import { EXPORT, exportNotes, KB_SEARCH, knowledgeBaseSearch, webEvidence } from "./tools";
import { tutor } from "./tutor";
import { EXPORT_FORMATS, type Conflict, type Pause, type Reply } from "./types";
import { verifier } from "./verifier";
import { webValidator } from "./webValidator";

// ---------- tools ----------

/** Runs the tool call in `s.call` and hands the result back to the agent that asked. */
async function tools(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  const { agent, name, args } = s.call!;
  const task = runningTask(s);
  const viaMcp = agent === "web_validator";
  log.step({ who: agent, type: "tool_call", tool: name, args: name === EXPORT.name ? s.exportRequest! : args, text: `Calls ${name}${viaMcp ? " on the MCP server" : ""}`, taskId: task.id });
  log.status(`Running ${name}…`);
  const started = Date.now();
  const result = (text: string) => log.step({ who: "tool", type: "tool_result", tool: name, text, taskId: task.id, ms: Date.now() - started });
  const go = (goto: string, update: Partial<State>) => new Command({ goto, update: { ...update, trace: log.trace, feed: log.feed } });
  const noted = (note: Omit<ToolNote, "tool" | "args">) => ({ call: null, toolNotes: [...s.toolNotes, { tool: name, args, ...note }] });
  try {
    if (name === KB_SEARCH.name) {
      // The Class Analyst has read the lectures and notes already: the textbook search shouldn't find them again.
      const { evidence, numbers } = addEvidence(s.evidence, await knowledgeBaseSearch(args as z.infer<typeof KB_SEARCH.schema>, s.student, agent !== "verifier" && s.classReport ? ["lecture", "notes"] : []));
      const labels = evidence.filter((e) => numbers.includes(e.n)).map((e) => `[${e.n}] ${e.label}`);
      result(labels.length ? `${labels.length} passages: ${labels.join("; ")}` : "Nothing relevant in the course material.");
      return go(agent, { evidence, ...noted({ result: numbers.length ? `passages ${numbers.map((n) => `[${n}]`).join("")}` : "nothing relevant in the course material", evidence: numbers }) });
    }
    if (viaMcp) {
      const results = await callMcpTool(name, args);
      result(results.length ? `${results.length} results: ${results.map((r) => `${r.title} (${new URL(r.url).hostname})`).join("; ")}` : "No results.");
      if (!results.length) return go(agent, noted({ result: "no results", evidence: [] }));
      return go("approve_web", { web: { claim: task.brief, query: String(args.query ?? ""), tool: name, results } });
    }
    if (name === EXPORT.name) {
      const { title, format } = s.exportRequest!;
      const files = await exportNotes(title, format, s);
      result(files.map((f) => `${f.name} (${Math.ceil(f.bytes / 1024)} KB)`).join(", "));
      log.say({ kind: "export", files });
      return go("planner", finish(s, task, files.map((f) => f.name).join(", ")));
    }
    throw new Error(`Unknown tool ${name}.`);
  } catch (err) {
    const error = log.failed({ who: "tool", tool: name, taskId: task.id, ms: Date.now() - started }, err);
    // The Web Validator may have another search tool to try. Everything else goes to the Planner.
    return viaMcp ? go(agent, noted({ result: error, evidence: [], failed: true })) : go("planner", fail(s, task, error));
  }
}

// ---------- pauses: the student decides ----------

const wait = (pause: Pause) => interrupt<Pause, Reply>(pause);

/** They typed something instead of answering: the Planner works out what it means. */
function heard(config: LangGraphRunnableConfig, text: string, pausedAt?: PauseNode): Command {
  const log = new Log(config);
  log.say({ kind: "student", text });
  return new Command({ goto: "planner", update: { inbox: text, ...(pausedAt ? { pausedAt } : {}), feed: log.feed } });
}

function approval(config: LangGraphRunnableConfig, text: string, taskId?: string) {
  const log = new Log(config);
  log.step({ who: "student", type: "approval", text, taskId });
  return (goto: string, update: Partial<State>) => new Command({ goto, update: { ...update, trace: log.trace } });
}
const because = (text?: string) => (text?.trim() ? `: "${text.trim()}"` : "");

const KEEP_PLAN = "Keep the current plan";

function askUser(s: State, config: LangGraphRunnableConfig): Command {
  const { question, options, about } = s.question!;
  const reply = wait({ kind: "clarify", question, options });
  const text = reply.action === "message" ? reply.text : "";
  const log = new Log(config);
  log.say({ kind: "note", agent: "planner", text: question });
  log.say({ kind: "student", text });
  const update = { question: null, feed: log.feed };
  if (text === KEEP_PLAN && s.plan) return new Command({ goto: s.pausedAt ?? "planner", update });
  return new Command({ goto: "planner", update: { ...update, inbox: [about, `(You asked: ${question})`, `Student's answer: ${text}`].filter(Boolean).join("\n") } });
}

function approvePlan(s: State, config: LangGraphRunnableConfig): Command {
  const { plan, goal } = s.proposed!;
  const reply = wait({ kind: "plan", plan, diff: diffPlans(s.plan, plan) });
  if (reply.action === "message") return heard(config, reply.text);
  // Approved, possibly after dropping tasks by hand. Claims checked while the proposal was open stay on record.
  const start = (approved: typeof plan, text: string) => {
    const checked = s.plan?.tasks.filter((t) => isCheck(t) && !approved.tasks.some((x) => x.id === t.id)) ?? [];
    return approval(config, text)("planner", { ...CLEAR_TASK, plan: { ...approved, tasks: [...checked, ...approved.tasks] }, goal, proposed: null, pausedAt: null, awaitProceed: false, asked: 0 });
  };
  if (reply.action === "edit") {
    const dropped = plan.tasks.filter((t) => t.status === "pending" && reply.removeTasks?.includes(t.id));
    const edited = dropTasks(plan, dropped.map((t) => t.id));
    const said = `Edited plan v${plan.version}${dropped.length ? `, removed: ${dropped.map((t) => t.title).join(", ")}` : ""}${because(reply.text)}`;
    if (reply.text?.trim()) return approval(config, said)("planner", { proposed: { plan: edited, goal }, inbox: `Change the proposed plan: ${reply.text.trim()}` });
    if (!edited.tasks.some((t) => t.status === "pending")) return approval(config, said)("ask_user", { proposed: null, question: { question: "That removes everything from the plan. What would you like to do instead?", options: s.plan?.version ? [KEEP_PLAN] : [], about: "" } });
    return start(edited, `${said}. Approved as edited.`);
  }
  if (reply.action !== "reject") return start(plan, `Approved plan v${plan.version}`);
  const text = reply.text?.trim();
  return approval(config, `Rejected plan v${plan.version}${because(text)}`)(text ? "planner" : "ask_user", {
    proposed: null,
    ...(text ? { inbox: `I rejected the plan you proposed for "${goal.summary}": ${text}` } : { question: { question: "What would you like to do instead?", options: s.plan?.version ? [KEEP_PLAN] : [], about: `The student rejected a plan for: ${goal.summary}.` } }),
  });
}

/** The sources contradict each other: the student says which one counts, for everything that comes after. */
function chooseSource(s: State, config: LangGraphRunnableConfig): Command {
  const open = s.conflicts.filter((c) => c.choice === null);
  const reply = wait({ kind: "conflict", conflicts: open });
  if (reply.action === "message") return heard(config, reply.text, "choose_source");
  const choices = reply.action === "choose" ? reply.choices : {};
  const decided = open.map((c): Conflict => ({ ...c, choice: choices[c.id] ?? "both" }));
  const label = (n: number) => s.evidence.find((e) => e.n === n)?.label ?? `[${n}]`;
  const said = decided.map((c) => `${c.topic}: ${c.choice === "a" ? `follow ${label(c.a)}` : c.choice === "b" ? `follow ${label(c.b)}` : c.choice === "web" ? "check it on the web" : "show both sides"}`);
  let { plan } = s;
  for (const c of decided) if (c.choice === "web") plan = addCheck(plan, "web_check", `${c.topic}: "${c.aClaim}" or "${c.bClaim}"?`, [], s.proposed?.plan.tasks.map((t) => t.id));
  return approval(config, `Decided on ${decided.length} contradiction${decided.length === 1 ? "" : "s"}: ${said.join("; ")}`)("planner", { plan, pausedAt: null, conflicts: s.conflicts.map((c) => decided.find((d) => d.id === c.id) ?? c) });
}

function approveWeb(s: State, config: LangGraphRunnableConfig): Command {
  const { results, ...about } = s.web!;
  const reply = wait({ kind: "web", ...about, results });
  if (reply.action === "message") return heard(config, reply.text, "approve_web");
  const task = runningTask(s).id;
  const keep = reply.action === "edit" ? results.filter((_, i) => reply.keep?.includes(i) ?? true) : reply.action === "reject" ? [] : results;
  const feedback = reply.action === "edit" || reply.action === "reject" ? reply.text?.trim() : "";
  if (!keep.length) return approval(config, `Rejected the web results${because(feedback)}`, task)("web_validator", { call: null, web: null, webRefused: true });
  const { evidence, numbers } = addEvidence(s.evidence, keep.map(webEvidence));
  const note: ToolNote = { tool: s.call!.name, args: s.call!.args, result: `the student approved ${numbers.map((n) => `[${n}]`).join("")}${feedback ? ` and said: ${feedback}` : ""}`, evidence: numbers };
  return approval(config, `Approved ${keep.length} of ${results.length} web results${because(feedback)}`, task)("web_validator", { call: null, web: null, evidence, toolNotes: [...s.toolNotes, note] });
}

function approveExport(s: State, config: LangGraphRunnableConfig): Command {
  const asked = s.exportRequest!;
  const reply = wait({ kind: "export", ...asked });
  if (reply.action === "message") return heard(config, reply.text, "approve_export");
  const task = runningTask(s);
  if (reply.action === "reject") {
    // A reason goes to the Planner, which may change the plan.
    const why = reply.text?.trim();
    return approval(config, `Rejected the export${because(why)}`, task.id)("planner", { ...skip(s, task, "You turned it down"), inbox: why ? `I rejected the export: ${why}` : null });
  }
  const edited = reply.action === "edit" ? { title: reply.title?.trim().slice(0, 120) || asked.title, format: EXPORT_FORMATS.find((f) => f === reply.format) ?? asked.format } : asked;
  return approval(config, `Approved the export: "${edited.title}" as ${edited.format}${reply.action === "edit" ? " (edited)" : ""}`, task.id)("tools", { exportRequest: edited });
}

function proceed(s: State, config: LangGraphRunnableConfig): Command {
  const next = s.plan!.tasks.find((t) => t.status === "pending");
  const reply = wait({ kind: "proceed", next: next?.title ?? "" });
  if (reply.action === "message") return heard(config, reply.text, "proceed");
  return approval(config, "Proceed")("planner", { awaitProceed: false });
}

// ---------- the graph ----------

const PAUSES = ["ask_user", "approve_plan", "choose_source", "approve_web", "approve_export", "proceed"];

// Sessions live in memory, and survive a hot reload in development. They are gone when the server restarts.
const shared = globalThis as typeof globalThis & { aheadAgentSessions?: MemorySaver };
export const sessions = (shared.aheadAgentSessions ??= new MemorySaver());

export const graph = new StateGraph(AgentState)
  .addNode("planner", planner, { ends: ["class_analyst", "resource_analyst", "matcher", "tutor", "verifier", "web_validator", ...PAUSES, "__end__"] })
  .addNode("class_analyst", classAnalyst, { ends: ["planner"] })
  .addNode("resource_analyst", resourceAnalyst, { ends: ["tools", "planner"] })
  .addNode("matcher", matcher, { ends: ["tools", "planner"] })
  .addNode("tutor", tutor, { ends: ["verifier", "approve_export", "planner", ...PAUSES, "__end__"] })
  .addNode("verifier", verifier, { ends: ["verifier", "tutor", "tools", "planner", ...PAUSES, "__end__"] })
  .addNode("web_validator", webValidator, { ends: ["tools", "planner"] })
  .addNode("tools", tools, { ends: ["resource_analyst", "matcher", "verifier", "web_validator", "approve_web", "planner"] })
  .addNode("ask_user", askUser, { ends: ["planner", ...PAUSES] })
  .addNode("approve_plan", approvePlan, { ends: ["planner", "ask_user"] })
  .addNode("choose_source", chooseSource, { ends: ["planner"] })
  .addNode("approve_web", approveWeb, { ends: ["web_validator", "planner"] })
  .addNode("approve_export", approveExport, { ends: ["tools", "planner"] })
  .addNode("proceed", proceed, { ends: ["planner"] })
  .addEdge(START, "planner")
  .compile({ checkpointer: sessions });
