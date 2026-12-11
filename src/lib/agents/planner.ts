// Planner / orchestrator: understands the request (or asks), decides which material has to be looked at, turns the
// topic map into a lesson plan, picks the next task, and replans when the student changes their mind or a task fails.
// It never teaches, searches or checks itself.

import { Command, END, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { z } from "zod";
import { COURSE } from "../course";
import { sourceLabel } from "../rag/courses";
import { DEPTHS } from "../twin";
import { extendMap } from "./matcher";
import { addCheck, addPreparation, buildPlan, diffPlans, isCheck, isPrep, nextTask, planLines, setTask, type DraftTask } from "./plan";
import { materialInScope, suggestions } from "./scope";
import { CLEAR_TASK, interruptedAt, Log, MAX_TOKENS, ruling, smallModel, structured, type State } from "./state";
import { AGENT_OF, PREP_KINDS, type Goal, type Plan, type PrepKind, type Task, type TraceEvent } from "./types";

const MAX_ATTEMPTS = 2;
const MAX_QUESTIONS = 2;
/** After this many failed tasks in one plan, the student decides how to go on: no endless replanning. */
const MAX_FAILURES = 3;

const DECISIONS = ["ask", "prepare", "plan", "follow_up", "check_claim", "continue", "retry"] as const;
const Decision = z.object({
  reason: z.string().describe("one sentence for the student: why this decision"),
  decision: z.enum(DECISIONS),
  goal: z.object({
    summary: z.string().describe("what the student wants from the whole session, one short phrase"),
    topic: z.string().nullable().describe("the subject they named; null if they didn't name one"),
    depth: z.enum(DEPTHS).nullable().describe("only if the student said it; else null"),
    is_lesson: z.boolean().describe("they want to be taught something, not just one question answered"),
  }),
  question: z.string().nullable().describe("decision ask: one friendly question to the student; else null"),
  options: z.array(z.string()).describe("decision ask: 2-4 short answers to pick from; else []"),
  prepare: z.array(z.enum(PREP_KINDS)).describe("decision prepare: what has to be looked at; else []"),
  subject: z.string().nullable().describe("decision prepare: the subject in the student's own words, 2-8 words, nothing added; else null"),
  claim: z.string().nullable().describe("decision check_claim: the claim or question to check, as one full sentence; else null"),
  on_web: z.boolean().describe("decision check_claim: they ask for it to be checked on the web or online; else false"),
  tasks: z
    .array(
      z.object({
        id: z.string(),
        title: z.string().describe('short name for the student; teach: the section title itself, without "Teach"'),
        kind: z.enum(["teach", "export"]),
        brief: z.string().describe("teach: what the section has to explain. export: the format, pdf, markdown or both"),
        topics: z.array(z.string()).describe("teach: ids of the topic map it builds on, e.g. m1; export: []"),
        depends_on: z.array(z.string()),
      }),
    )
    .describe("decision plan: every task still to do, in order; else []"),
});
type Decision = z.infer<typeof Decision>;

/** What the Planner is asked: what a message means, a plan from the topic map, or how to go on after a failure. */
type Occasion = "message" | "plan" | "failure";

async function decide(s: State, log: Log, situation: string, occasion: Occasion = "message"): Promise<{ d: Decision; used: Pick<TraceEvent, "model" | "tokens" | "ms"> }> {
  const base = s.proposed?.plan ?? s.plan;
  const goal = s.proposed?.goal ?? s.goal;
  const file = s.student.file ? (await materialInScope(s.student.file))[0] : null;
  const said = s.feed.flatMap((f) => (f.kind === "student" && !situation.includes(f.text) ? [f.text] : [])).slice(-4);
  // Only the rules that can apply right now: the Planner is called more often than any other agent.
  const message = occasion === "message";
  const hasMap = s.map.length > 0;
  const rules = (when: boolean, ...lines: string[]) => (when ? lines : []);
  const system = [
    `You are the Planner of Ahead, an AI tutor for the university course "${COURSE.title}". You decide what the other agents do. You never teach or answer yourself.`,
    ...rules(
      message,
      "Decisions:",
      '- "ask": they named no subject at all ("teach me this", "help me study"). Never guess: ask which topic and how deep, in one question. If they named any subject, however specific, never ask.',
      '- "prepare": they want to learn or ask about a subject the topic map below doesn\'t cover yet. Choose only what is needed: class = compare the lecture transcript with the student\'s notes; resources = search the textbook; match = join both into a topic map and find contradictions. A lesson, or anything about their notes: class, resources, match. One quick question: resources only.',
      '- "check_claim": they ask if one statement is true, doubt something, want one fact looked up, or ask for a web search, also on a subject outside the plan. The plan stays as it is.',
    ),
    ...rules(
      message && hasMap,
      '- "plan": the topic map covers the subject, so the lesson can be planned, or an existing plan has to change (skip, add, reorder, shorter, other format) without new material.',
      '- "follow_up": a question about what was just taught, which the gathered material can answer.',
    ),
    ...rules(message && !!base?.tasks.length, '- "continue": they only want to go on as planned.'),
    ...rules(message && !!s.plan?.tasks.some((t) => t.status === "failed"), '- "retry": only after a failure.'),
    ...rules(hasMap, "Task kinds for a plan: teach (the Tutor teaches ONE section, the Verifier checks it); export (the session's notes as a file). 2-3 sections for a lesson, 1 for a question; the order follows what builds on what (depends_on). Give sections on gaps in the student's notes priority. End a lesson with export unless they don't want it. Plan only what they asked for, and respect what they ruled out earlier."),
    ...rules(hasMap && !!base?.version, "When you revise: finished tasks stay (don't list them), keep the ids of tasks that stay as they are, give new tasks new ids, and leave out what is no longer wanted."),
  ].join("\n");
  const user = [
    file ? `The student has limited the session to the file "${sourceLabel(file)}": "this" means that file, so it counts as the subject.` : "",
    goal ? `Current goal: ${goal.summary}${goal.depth ? ` (${goal.depth})` : ""}` : "No goal yet.",
    said.length ? `What the student said earlier: ${said.map((x) => `"${x.slice(0, 250)}"`).join("; ")}` : "",
    s.map.length ? `Topic map:\n${s.map.map((m) => `${m.id} ${m.title}: ${m.summary.slice(0, 110)}${m.inNotes ? ` (student's notes: ${m.inNotes}${m.gap ? `, lacking: ${m.gap.slice(0, 100)}` : ""})` : ""}`).join("\n")}` : "The topic map is empty: nothing has been prepared.",
    s.conflicts.some((c) => c.choice) ? `Contradictions the student decided: ${s.conflicts.filter((c) => c.choice).map(ruling).join(" | ")}` : "",
    s.checks.length ? `Claims checked: ${s.checks.map((c) => `${c.claim}: ${c.verdict}`).join("; ")}` : "",
    base?.tasks.length ? `${s.proposed ? "Proposed plan, not approved yet" : "Current plan"}:\n${planLines(base)}` : "No plan yet.",
    s.asked >= MAX_QUESTIONS ? "You have asked enough questions: go on with sensible assumptions and name them in reason." : "",
    situation,
  ]
    .filter(Boolean)
    .join("\n\n");
  log.status("Planner: thinking about the next step…");
  const started = Date.now();
  const res = await structured("planner", { schema: Decision, schemaName: "planner_decision", system, user, onStatus: log.status, reasoningEffort: "low", temperature: 0.2, maxTokens: MAX_TOKENS.plan, ...(occasion === "failure" ? smallModel() : {}) });
  return { d: res.data, used: { model: res.model, tokens: res.tokens, ms: Date.now() - started } };
}

const go = (goto: string, log: Log, update: Partial<State> = {}) => new Command({ goto, update: { ...update, trace: log.trace, feed: log.feed } });

export async function planner(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  if (s.inbox) return onMessage(s, log, s.inbox);
  const failed = s.plan?.tasks.find((t) => t.status === "failed" && !t.handled);
  if (failed) return onFailure(s, log, failed);
  return schedule(s, log);
}

/** What happens next, in plain code: the first task whose dependencies are met, or the point where the student decides. */
async function schedule(s: State, log: Log, update: Partial<State> = {}): Promise<Command> {
  const now = { ...s, ...update } as State;
  const { plan } = now;
  const task = plan && nextTask(plan);
  if (!task || !isCheck(task)) {
    // Checks come first; then the contradictions, because the plan and the lesson depend on what the student decides.
    if (now.conflicts.some((c) => c.choice === null) && !(task && isPrep(task))) return go("choose_source", log, update);
    if (now.proposed) return go("approve_plan", log, update);
    if (now.drafting && !(task && isPrep(task))) return draftPlan(now, log, update);
    if (!task) {
      if (plan?.version) {
        log.step({ who: "planner", type: "decision", text: "Every task is settled: the plan is complete." });
        log.say({ kind: "note", agent: "planner", text: "That's the whole plan. Tell me what you'd like to do next." });
      }
      return go(END, log, { ...update, awaitProceed: false, pausedAt: null });
    }
    if (now.awaitProceed && !isPrep(task)) return go("proceed", log, { ...update, pausedAt: null });
  }
  const agent = AGENT_OF[task.kind];
  log.step({ who: "planner", type: "decision", text: `Next: ${task.id} "${task.title}" → ${agent}${task.dependsOn.length ? ` (${task.dependsOn.join(", ")} settled)` : ""}`, taskId: task.id });
  return go(agent, log, { ...update, ...CLEAR_TASK, pausedAt: null, plan: setTask(plan!, task.id, { status: "running", attempts: task.attempts + 1, note: null }) });
}

function ask(log: Log, s: State, question: string, options: string[], about: string, update: Partial<State> = {}): Command {
  log.step({ who: "planner", type: "decision", text: `Asks the student: ${question}` });
  return go("ask_user", log, { ...update, inbox: null, question: { question, options: options.slice(0, 7), about }, asked: s.asked + 1 });
}

/** Read-only work on the course material. It needs no approval; the lesson plan that comes out of it does. */
function prepare(s: State, log: Log, d: Decision, goal: Goal, request: string): Promise<Command> {
  const subject = d.subject?.trim() || goal.topic || goal.summary;
  // Notes pasted in for this session are there to be checked: that must not depend on the model.
  const compare = s.student.notes.trim() && !s.evidence.some((e) => e.id.startsWith("pasted:"));
  const kinds: PrepKind[] = compare ? [...PREP_KINDS] : d.prepare.length ? d.prepare : d.goal.is_lesson ? [...PREP_KINDS] : ["resources"];
  // Nothing to match with only one report.
  const wanted = kinds.filter((k) => k !== "match" || (kinds.includes("class") && kinds.includes("resources")));
  const plan = addPreparation(s.plan, wanted.length ? wanted : ["resources"], subject);
  log.step({ who: "planner", type: "plan", text: `Looks at the material first: ${plan.tasks.filter((t) => isPrep(t) && t.status === "pending").map((t) => `${t.id} ${AGENT_OF[t.kind]}`).join(" → ")}. ${d.reason}`, args: { subject } });
  return schedule(s, log, {
    inbox: null,
    plan,
    goal: s.plan?.version ? s.goal : goal,
    drafting: { request, goal, before: s.proposed ? planLines(s.proposed.plan) : null },
    proposed: null,
    classReport: null,
    resourceReport: null,
    pausedAt: null,
    awaitProceed: false,
  });
}

/** The material is ready: make the lesson plan from the topic map. */
async function draftPlan(s: State, log: Log, update: Partial<State>): Promise<Command> {
  const { request, goal, before } = s.drafting!;
  // Without the Matcher (a quick question, or it failed), the reports themselves are the map.
  const last = s.plan!.tasks.findLast((t) => isPrep(t));
  const topics = [...(s.classReport?.topics ?? []), ...(s.resourceReport?.topics ?? [])];
  const map = last?.kind === "match" && last.status === "done" ? s.map : extendMap(s.map, topics.map((t) => ({ ...t, inNotes: null, gap: null })));
  const state = { ...s, map };
  if (!map.length) return ask(log, s, `There is nothing about ${goal.topic ?? goal.summary} in the course material. Should it be looked up on the web, or would you like another topic?`, ["Look it up on the web", ...suggestions().slice(0, 2)], request, { ...update, drafting: null });
  const { d, used } = await decide(
    state,
    log,
    [`The student's request: """${request}"""`, before ? `They were looking at this proposal, which was never approved:\n${before}\nPut what they still want of it into the new plan.` : "", 'The material for it is prepared: the topic map above is up to date. Decision: "plan". Make the plan from the topic map.'].filter(Boolean).join("\n\n"),
    "plan",
  );
  log.step({ who: "planner", type: "decision", text: `Plans the lesson from ${map.length} topics: ${d.reason}`, ...used });
  const fallback: DraftTask[] = map.slice(-3).map((m, i) => ({ id: `new${i}`, title: m.title, kind: "teach", brief: m.summary, topics: [m.id], depends_on: [] }));
  return propose(state, log, d.tasks.length ? d.tasks : fallback, { ...goal, depth: goal.depth ?? d.goal.depth }, d.reason, { ...update, map, drafting: null });
}

/** Put a plan in front of the student. Nothing in it runs before they approve it. */
function propose(s: State, log: Log, draft: DraftTask[], goal: Goal, reason: string, update: Partial<State> = {}): Command {
  // Version numbers count approved plans: a proposal that is edited before approval keeps its number.
  const plan: Plan = buildPlan(draft, s.proposed?.plan ?? s.plan, s.map, goal.summary, reason, (s.plan?.version ?? 0) + 1);
  const diff = diffPlans(s.plan, plan);
  const open = plan.tasks.filter((t) => t.status === "pending");
  if (!open.length) return ask(log, s, "That leaves nothing to do. What would you like to learn?", suggestions(), "", update);
  log.step({
    who: "planner",
    type: "plan",
    text: diff ? `Revised plan v${plan.version}: ${diff.kept.length} kept, ${diff.added.length} added, ${diff.removed.length} removed. ${reason}` : `Plan v${plan.version} with ${open.length} tasks. ${reason}`,
    args: diff ?? open.map((t) => `${t.id} ${t.kind}: ${t.title}${t.dependsOn.length ? ` ← ${t.dependsOn.join(", ")}` : ""}`),
  });
  return go("approve_plan", log, { ...update, inbox: null, proposed: { plan, goal } });
}

/** What the student said: a new request, a change of mind, an answer, or a question about the lesson. */
async function onMessage(s: State, log: Log, message: string): Promise<Command> {
  const situation = `The student says: """${message}"""`;
  let { d, used } = await decide(s, log, situation);
  if (d.decision === "ask" && d.goal.topic) {
    // Asking although the subject is clear only annoys.
    log.step({ who: "planner", type: "decision", text: `Wanted to ask, but the subject is clear: ${d.goal.topic}`, ...used });
    ({ d, used } = await decide(s, log, `${situation}\n\nThe subject is clear ("${d.goal.topic}"): don't ask.`));
  }
  const before = s.proposed?.goal ?? s.goal;
  const goal: Goal = { summary: d.goal.summary, topic: d.goal.topic ?? before?.topic ?? null, depth: d.goal.depth ?? before?.depth ?? s.student.slice?.depth ?? null };
  const mayAsk = s.asked < MAX_QUESTIONS;
  log.step({ who: "planner", type: "decision", text: `${d.decision}: ${d.reason}`, args: { goal: d.goal.summary, topic: d.goal.topic, depth: goal.depth, ...(d.decision === "prepare" ? { prepare: d.prepare, subject: d.subject } : {}), ...(d.claim ? { claim: d.claim } : {}) }, ...used });

  // The checks that must not depend on the model: no work without a subject, no lesson without a depth.
  const wantsLesson = d.decision === "prepare" || d.decision === "plan";
  if (mayAsk && ((d.decision === "ask" && !d.goal.topic) || (wantsLesson && !goal.topic && !s.student.file))) {
    // Before anything has been read, the model can only guess at topics: offer the ones there is material for.
    const options = d.options.filter((o) => o.trim());
    return ask(log, s, d.question?.trim() || "Which topic would you like to study, and do you want a quick overview or the details?", options.length > 1 && s.map.length ? options : suggestions(), message);
  }
  if (mayAsk && wantsLesson && d.goal.is_lesson && !goal.depth) return ask(log, s, `How deep should we go into ${goal.topic ?? d.goal.summary}?`, ["A short overview", "A detailed lesson"], message);

  if (d.decision === "check_claim") {
    const claim = d.claim?.trim() || message;
    // The course material comes first, unless they ask for the web, or it has left this claim open before.
    const plain = (x: string) => x.toLowerCase().match(/[a-z0-9]+/g)?.join(" ");
    const open = s.checks.some((c) => c.verdict === "not_confirmed" && plain(c.claim) === plain(claim));
    const plan = addCheck(s.plan, d.on_web || open ? "web_check" : "check", claim, [], s.proposed?.plan.tasks.map((t) => t.id));
    return schedule(s, log, { inbox: null, plan });
  }
  if (d.decision === "follow_up" && s.map.length) return go("tutor", log, { inbox: null, followUp: message });
  if (d.decision === "continue" && (s.plan || s.proposed)) {
    // A pause in the middle of something: go back to it. "Proceed" and answered questions just move on.
    const pause = interruptedAt(s);
    if (pause && pause !== "proceed") return go(pause, log, { inbox: null });
    // Going on after a failure they were asked about: the failed task no longer blocks anything.
    const plan = s.plan && { ...s.plan, tasks: s.plan.tasks.map((t) => (t.status === "failed" ? { ...t, handled: true } : t)) };
    return schedule(s, log, { inbox: null, plan, awaitProceed: false });
  }
  const failed = s.plan?.tasks.findLast((t) => t.status === "failed");
  if (d.decision === "retry" && failed) return schedule(s, log, { inbox: null, plan: setTask(s.plan!, failed.id, { status: "pending", attempts: 0, handled: false }) });
  if (d.decision === "plan" && s.map.length && d.tasks.length) return propose(s, log, d.tasks, goal, d.reason);
  return prepare(s, log, d, goal, message);
}

/** A task failed: try again, go on without it, plan around it, or ask the student. */
async function onFailure(s: State, log: Log, task: Task): Promise<Command> {
  if (task.kind === "check") {
    // The course material couldn't settle the claim, for whatever reason: that is what the Web Validator is for.
    log.step({ who: "planner", type: "decision", text: `After the failure of ${task.id}: hands the claim to the Web Validator instead`, taskId: task.id });
    return schedule(s, log, { plan: addCheck(setTask(s.plan!, task.id, { handled: true }), "web_check", task.brief, [task.id], s.proposed?.plan.tasks.map((t) => t.id)) });
  }
  const giveUp = s.plan!.tasks.filter((t) => t.status === "failed").length >= MAX_FAILURES;
  const canRetry = !giveUp && task.attempts < MAX_ATTEMPTS;
  const { d, used } = await decide(
    s,
    log,
    [
      `Task ${task.id} (${task.kind}: "${task.title}") failed on attempt ${task.attempts}: ${task.note}`,
      giveUp
        ? 'Several tasks have failed: choose "ask", say in one sentence what went wrong, and offer 2-3 ways to go on.'
        : `Choose: ${canRetry ? '"retry" (only if the error looks temporary), ' : ""}"continue" (go on without this task), "plan" (a revised plan that still reaches the goal another way; list every task still to do), or "ask" (the student has to choose).`,
      "Ways around a failure: a tool that failed for good will fail again. A PDF that can't be made → plan an export as markdown. A web check that can't run → continue: the claim stays marked as not confirmed. Lecture and notes can't be read → continue with the textbook. Nothing relevant was found → ask for another topic, and offer to look it up on the web.",
    ].join("\n"),
    "failure",
  );
  // While the material is still being prepared, or without any, there is no lesson plan to revise.
  const wanted = d.decision === "plan" && (s.drafting || !s.map.length) ? "continue" : d.decision;
  const decision = giveUp ? "ask" : wanted === "retry" && !canRetry ? "continue" : wanted;
  log.step({ who: "planner", type: "decision", text: `After the failure of ${task.id}: ${decision}. ${d.reason}`, taskId: task.id, ...used });
  if (decision === "retry") return schedule(s, log, { plan: setTask(s.plan!, task.id, { status: "pending" }) });

  const plan = setTask(s.plan!, task.id, { handled: true });
  // Whatever is decided, the student sees that a claim stayed open.
  const checks: Partial<State> = isCheck(task) ? { checks: [...s.checks, { claim: task.brief, verdict: "not_confirmed", statement: `It couldn't be checked: ${task.note}`, citations: [], by: "web_validator" }] } : {};
  if (checks.checks) log.say({ kind: "check", check: checks.checks.at(-1)! });
  if (decision === "plan" && d.tasks.length) {
    log.say({ kind: "note", agent: "planner", text: `I couldn't finish "${task.title}": ${task.note} ${d.reason}` });
    return propose({ ...s, plan }, log, d.tasks, s.goal!, d.reason, { ...checks, plan });
  }
  if (decision === "continue" || decision === "plan") {
    log.say({ kind: "note", agent: "planner", text: `I couldn't finish "${task.title}": ${task.note} I'm moving on without it.` });
    return schedule(s, log, { ...checks, plan });
  }
  return ask(log, s, d.question?.trim() || `I couldn't finish "${task.title}": ${task.note} What should I do?`, d.options.length > 1 ? d.options : ["Continue without it", "Let me change the topic"], `Task "${task.title}" failed: ${task.note}`, { ...checks, plan });
}
