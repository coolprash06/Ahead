// What run-scenarios.mts and flow.mts share: helpers that read a finished session, the checks on the recorded demo
// session, and the starting points of the failure scenarios.

import { readFileSync } from "node:fs";
import { addCheck, setTask } from "../src/lib/agents/plan.ts";
import type { Answered } from "../src/lib/agents/record.ts";
import type { State } from "../src/lib/agents/state.ts";
import type { AgentView, MapTopic, Pause, Plan, Task, TraceEvent } from "../src/lib/agents/types.ts";

type PauseOf<K extends Pause["kind"]> = Extract<Pause, { kind: K }>;
export interface Check {
  name: string;
  ok: boolean;
}
/** What the checks can look at. */
export interface Run {
  view: AgentView;
  pauses: Answered[];
}

export const tools = (t: TraceEvent[], type: TraceEvent["type"] = "tool_call") => t.filter((e) => e.type === type).map((e) => e.tool);
export const sections = (v: AgentView) => v.feed.filter((f) => f.kind === "section");
export const cited = (v: AgentView) => sections(v).length > 0 && sections(v).every((f) => f.citations.length > 0 && f.citations.every((n) => f.markdown.includes(`[${n}]`) && v.evidence.some((e) => e.n === n && e.label)));
export const agents = (v: AgentView) => new Set(v.trace.map((e) => e.who).filter((w) => w !== "tool" && w !== "student"));
const pausesOf = <K extends Pause["kind"]>(r: Run, kind: K) => r.pauses.filter((p) => p.pause.kind === kind) as (Answered & { pause: PauseOf<K> })[];
/** No task ran before its dependencies were settled, judging by the order in the trace. */
export function dependenciesHeld(r: Run): boolean {
  const started = r.view.trace.filter((e) => e.who === "planner" && e.text.startsWith("Next:")).map((e) => e.taskId);
  return (r.view.plan?.tasks ?? []).every((t) => t.dependsOn.every((d) => !started.includes(t.id) || !started.includes(d) || started.indexOf(d) < started.lastIndexOf(t.id)));
}
/** Everything the student got to read as a fact: sections and settled claims. */
export const published = (v: AgentView) => v.feed.map((f) => (f.kind === "section" ? f.markdown : f.kind === "check" && f.check.verdict !== "not_confirmed" ? f.check.statement : "")).join("\n");
export const checksOf = (v: AgentView) => v.feed.flatMap((f) => (f.kind === "check" ? [f.check] : []));
export const web = (v: AgentView) => v.evidence.filter((e) => e.origin === "web");
/** Every call of a gated tool comes right after the student approved it. */
export function approvedBefore(v: AgentView, tool: string, words: string): boolean {
  return v.trace.every((e, i) => e.type !== "tool_call" || e.tool !== tool || v.trace.slice(0, i).findLast((x) => x.type === "approval")?.text.startsWith(words));
}

/** A wrong claim is looked up in the course material, then on the web, and settled with the results the student approved. */
export function claimChecks(r: Run): Check[] {
  const at = (found: (e: TraceEvent) => boolean) => r.view.trace.findIndex(found);
  const material = at((e) => e.who === "verifier" && e.tool === "knowledge_base_search");
  const search = at((e) => e.who === "web_validator" && e.type === "tool_call" && /MCP/.test(e.text));
  const check = checksOf(r.view).findLast((c) => c.by === "web_validator");
  return [
    { name: "The course material was searched before the web", ok: material >= 0 && search > material },
    { name: "The student approved part of the web results", ok: r.view.trace.some((e) => e.type === "approval" && /^Approved 2 of \d+ web results/.test(e.text)) },
    { name: "Only the approved results were used", ok: web(r.view).length === 2 },
    { name: "The claim is marked as not true", ok: check?.verdict === "contradicted" },
    { name: "The correction cites an approved web result", ok: !!check?.citations.length && check.citations.every((n) => web(r.view).some((e) => e.n === n)) },
  ];
}

// ---------- the demo session: one live run, four scenarios ----------

export interface Part {
  id: string;
  title: string;
  expected: string;
  checks: (r: Run) => Check[];
}
export const DEMO: Part[] = [
  {
    id: "vague",
    title: "Incomplete request",
    expected: "a clarifying question before anything else, then a plan for the answer",
    checks: (r) => [
      { name: "The first thing it does is ask", ok: r.pauses[0]?.pause.kind === "clarify" },
      { name: "No plan and no tool call before the answer", ok: !!r.pauses[0] && !r.pauses[0].plan && !tools(r.view.trace.slice(0, r.pauses[0].traceLength)).length },
      { name: "The plan is about the student's answer", ok: /FP16|FP32|format|precision/i.test(JSON.stringify(pausesOf(r, "plan")[0]?.pause.plan.tasks.filter((t) => t.kind === "teach") ?? "")) },
    ],
  },
  {
    id: "conflict",
    title: "Conflicting sources: a common misconception in pasted notes",
    expected: "the misconception, pasted in as a deliberate test, is flagged; the student picks the course source, and the lesson follows it",
    checks: (r) => {
      const source = (n: number) => r.view.evidence.find((e) => e.n === n);
      const pauses = r.pauses.map((p) => p.pause.kind);
      const asked = pausesOf(r, "conflict");
      const planted = asked.flatMap((p) => p.pause.conflicts).find((c) => source(c.a)?.label.startsWith("My notes (added"));
      const chosen = planted && asked.flatMap((p) => (p.reply?.action === "choose" ? [p.reply.choices[planted.id]] : [])).at(-1);
      return [
        { name: "The misconception was flagged against another source", ok: !!planted && source(planted.b)?.origin !== "notes" },
        { name: "The student was asked before the plan was made", ok: pauses.includes("conflict") && pauses.indexOf("conflict") < pauses.indexOf("plan") },
        { name: "The student's choice of the course source is on record", ok: chosen === "b" && r.view.trace.some((e) => e.type === "approval" && /^Decided on/.test(e.text) && /follow/.test(e.text)) },
        { name: "The lesson teaches the chosen version, 2 bytes or 16 bits, with citations", ok: sections(r.view).some((f) => /\b(2|two)[ -]bytes?|\b16[ -]bits?/i.test(f.markdown)) && cited(r.view) },
      ];
    },
  },
  {
    id: "change",
    title: "Requirement change mid-session",
    expected: "after the section, the student wants Markdown instead of the PDF: a revised plan that keeps finished work and is approved again before it runs",
    checks: (r) => {
      const at = pausesOf(r, "plan").findLast((p) => p.pause.plan.version === 2 && p.reply?.action !== "reject");
      const plan = at?.pause.plan;
      const done = at?.plan?.tasks.filter((t) => t.status === "done") ?? [];
      const files = r.view.feed.flatMap((f) => (f.kind === "export" ? f.files : [])).map((f) => f.name);
      return [
        { name: "The plan was revised (v2) and approved again", ok: !!at?.pause.diff && r.view.plan?.version === 2 && r.view.trace.some((e) => e.type === "approval" && /^(Approved|Edited) plan v2/.test(e.text)) },
        { name: "Finished tasks were kept", ok: done.some((t) => t.kind === "teach") && done.every((t) => plan?.tasks.some((x) => x.id === t.id && x.status === "done")) },
        { name: "The PDF export was replaced", ok: !!at?.pause.diff?.removed.length && !!plan?.tasks.some((t) => t.kind === "export" && t.status === "pending" && /markdown/i.test(`${t.title} ${t.brief}`)) },
        { name: "Only Markdown was exported, after approval", ok: files.length > 0 && files.every((f) => f.endsWith(".md")) && approvedBefore(r.view, "export_notes", "Approved the export") },
      ];
    },
  },
  {
    id: "web-approval",
    title: "A wrong claim in the middle of a lesson, with web results the student approves",
    expected: "the course material doesn't settle it → MCP web search → two results approved → cited correction",
    checks: claimChecks,
  },
];

// ---------- starting points of the failure scenarios ----------
// What comes before the failing tool is tested by other runs: these sessions begin right in front of it.

const CLAIM = "MCP hosts are the same thing as MCP servers.";
const said = (text: string) => ({ kind: "student" as const, text, id: crypto.randomUUID() });

/** The Verifier found nothing in the course material, and the claim waits for the Web Validator. */
export function claimHandedOver(): Partial<State> {
  let plan = addCheck(null, "check", CLAIM);
  const id = plan.tasks[0]!.id;
  plan = setTask(plan, id, { status: "done", attempts: 1, note: "Not settled by the course material" });
  return { feed: [said(`My friend says: ${CLAIM} Is that right?`)], plan: addCheck(plan, "web_check", CLAIM, [id]) };
}

/** The first section of the saved `lesson` run has been taught, and its export as a PDF is next. */
export function sectionTaught(): Partial<State> {
  const { view } = JSON.parse(readFileSync(new URL("traces/lesson.json", import.meta.url), "utf8")) as { view: AgentView };
  const section = sections(view)[0]!;
  const map: MapTopic[] = view.feed.flatMap((f) => (f.kind === "map" ? f.topics : []));
  const task = (t: Pick<Task, "id" | "title" | "kind" | "brief" | "dependsOn" | "status">): Task => ({ topics: [], attempts: 0, note: null, ...t });
  const plan: Plan = {
    version: 1,
    goal: `A short section, "${section.title}", and the notes as a PDF`,
    reason: "",
    tasks: [task({ id: "t1", title: section.title, kind: "teach", brief: section.title, dependsOn: [], status: "done" }), task({ id: "t2", title: "Export the notes as a PDF", kind: "export", brief: "pdf", dependsOn: ["t1"], status: "pending" })],
  };
  return { feed: [said("Teach me this in one short section, then export my notes as a PDF."), section], evidence: view.evidence, map, plan, goal: { summary: plan.goal, topic: section.title, depth: "short" } };
}
