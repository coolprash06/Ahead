// End-to-end evals for the agent mode, made to cost as little AI quota as possible: a scripted student talks to the
// real agents (LLM, Qdrant, the MCP server), through the same runTurn() as /api/agent, on the demo topic.
// Every check reads the session's state or trace, never the model's word for it.
//
//   npm run eval:agents                      the scenarios that haven't passed yet
//   npm run eval:agents -- lesson claim      these, also if they have passed before
//   npm run eval:agents -- --demo            no AI call: checks the last recorded demo session (record.ts), which
//                                            stands for four scenarios. --demo=<session id> picks another one
//   npm run eval:agents -- --report          no AI call: only rebuilds the tables
//
// Writes eval/traces/<scenario>.json (checks, plan versions, full trace) and .md (readable), then rebuilds the tables
// in eval/results.md from all saved traces. The "Observed limitations" part of that file is written by hand and kept.
// AGENT_MODEL picks one model for all agents (default: GROQ_MODEL, and the small model for the small steps).

import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractText, getDocumentProxy } from "unpdf";
import { agents, approvedBefore, checksOf, cited, claimChecks, claimHandedOver, DEMO, dependenciesHeld, published, sections, sectionTaught, web, type Check, type Run } from "./checks.mts";
import { closeMcp } from "../src/lib/agents/mcp.ts";
import { readFileById } from "../src/lib/agents/notes.ts";
import { recordingsDir, type Recording } from "../src/lib/agents/record.ts";
import { runTurn, type TurnInput } from "../src/lib/agents/session.ts";
import type { State } from "../src/lib/agents/state.ts";
import type { AgentView, Pause, Reply, TraceEvent } from "../src/lib/agents/types.ts";
import { RouteError } from "../src/lib/llm.ts";
import { doubtSlice, emptyTwin } from "../src/lib/twin.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACES = path.join(HERE, "traces");
const MAX_TURNS = 25;
/** One-minute waits per turn when the AI service is busy. A used-up daily quota ends the scenario at once. */
const MAX_WAITS = 2;

interface Scenario {
  id: string;
  title: string;
  expected: string;
  env?: Record<string, string>;
  say: string;
  /** Begins in the middle of a session, right before what is tested, instead of with `say`. */
  start?: () => Partial<State>;
  /** A session that needs more AI calls than this has gone wrong: it is stopped. */
  maxCalls?: number;
  /** Notes the student pasted in for the session. */
  notes?: string;
  /** Replies that differ from "approve everything". Null ends the run. */
  reply?: (pause: Pause, earlier: Pause[]) => Reply | null | undefined;
  checks: (r: Run) => Check[] | Promise<Check[]>;
}

const say = (text: string): Reply => ({ action: "message", text });
const approve: Reply = { action: "approve" };

function defaultReply(pause: Pause): Reply {
  if (pause.kind === "clarify") return say(pause.options[0] ?? "A short overview, please.");
  if (pause.kind === "conflict") return { action: "choose", choices: Object.fromEntries(pause.conflicts.map((c) => [c.id, "both" as const])) };
  return approve;
}

const HOSTS = "My friend says MCP hosts are the same thing as MCP servers. Is that right?";
const SAME = /hosts? (and|are|is) (the same|identical)|same (thing )?as (the |an? )?(mcp )?server/i;

// ---------- scenarios ----------

const SCENARIOS: Scenario[] = [
  {
    id: "lesson",
    title: "Normal lesson",
    expected: "lecture + notes + textbook are matched, a plan is approved, verified sections with citations, approved export",
    say: "Teach me fine-tuning and quantization: a short overview in two sections, then export my notes as pdf and markdown.",
    checks: async (r) => {
      const files = r.view.feed.flatMap((f) => (f.kind === "export" ? f.files : []));
      const pdf = files.find((f) => f.name.endsWith(".pdf"));
      const md = files.find((f) => f.name.endsWith(".md"));
      const pdfText = pdf ? (await extractText(await getDocumentProxy(new Uint8Array(readFileById(pdf.id)!.data)), { mergePages: true })).text : "";
      const report = r.view.feed.find((f) => f.kind === "class")?.report;
      const approvedAt = r.view.trace.findIndex((e) => e.type === "approval" && e.text.startsWith("Approved plan"));
      return [
        { name: "Nothing was taught or exported before the plan was approved", ok: approvedAt > 0 && !r.view.trace.slice(0, approvedAt).some((e) => e.who === "tutor" || e.tool === "export_notes") },
        { name: "Tasks ran in dependency order and all were settled", ok: dependenciesHeld(r) && !!r.view.plan?.tasks.every((t) => t.status !== "pending" && t.status !== "running") },
        { name: "Planner, both analysts, Matcher, Tutor and Verifier took part", ok: ["planner", "class_analyst", "resource_analyst", "matcher", "tutor", "verifier"].every((a) => agents(r.view).has(a as never)) },
        { name: "Gaps in the notes were reported, each with a lecture passage", ok: !!report?.gaps.length && report.gaps.every((g) => r.view.evidence.find((e) => e.n === g.n)?.origin === "lecture") },
        { name: "The topic map joins class material and textbook", ok: r.view.feed.some((f) => f.kind === "map" && f.topics.some((t) => new Set(t.evidence.map((n) => r.view.evidence.find((e) => e.n === n)?.origin)).size > 1)) },
        { name: "At least two sections, every one with valid citations", ok: sections(r.view).length >= 2 && cited(r.view) },
        { name: "The Verifier confirmed statements in every section", ok: sections(r.view).every((f) => f.checked > 0) },
        { name: "PDF and Markdown exported after approval, with a source list", ok: !!md && /Sources/.test(pdfText) && /\[\d+\]/.test(pdfText) && approvedBefore(r.view, "export_notes", "Approved the export") },
      ];
    },
  },
  {
    id: "claim",
    title: "A wrong claim, settled with APPROVED web results",
    expected: "the course material doesn't settle it → MCP web search → two results approved → cited correction",
    say: HOSTS,
    reply: (p) => (p.kind === "web" ? { action: "edit", keep: [0, 1] } : undefined),
    checks: claimChecks,
  },
  {
    id: "tutor-error",
    title: "The Verifier catches a mistake of the Tutor",
    env: { INJECT_TUTOR_CLAIM: "MCP stands for Model-to-Client Protocol. MCP hosts are the same as MCP servers." },
    expected: "two false sentences, planted in the draft as a deliberate test, never reach the student",
    say: "What is the Model Context Protocol? One short section, no export.",
    checks: (r) => {
      const removed = sections(r.view).flatMap((f) => f.removed);
      return [
        { name: "The false sentences were in the Tutor's draft", ok: r.view.trace.some((e) => e.who === "tutor" && e.text.startsWith("TEST:")) },
        { name: "\"Model-to-Client Protocol\" was caught", ok: !/model-to-client/i.test(published(r.view)) && (removed.some((x) => /model-to-client/i.test(x.text)) || r.view.trace.some((e) => e.who === "verifier" && /model-to-client/i.test(JSON.stringify(e.args ?? "")))) },
        { name: "\"Hosts are the same as servers\" was caught", ok: !sections(r.view).some((f) => SAME.test(f.markdown)) && (removed.some((x) => SAME.test(x.text)) || r.view.trace.some((e) => e.who === "verifier" && SAME.test(JSON.stringify(e.args ?? "")))) },
        { name: "What remained is cited, with the right name", ok: cited(r.view) && sections(r.view).some((f) => /model context protocol/i.test(f.markdown)) },
      ];
    },
  },
  {
    id: "search-failure",
    title: "Tool failure: one MCP tool is down",
    env: { FORCE_TOOL_FAILURE: "web_search" },
    expected: "the Web Validator switches to the other search tool by itself",
    say: HOSTS,
    start: claimHandedOver,
    maxCalls: 4,
    // The results of the other tool are on the table: what happens with them is tested elsewhere.
    reply: () => null,
    checks: (r) => [
      { name: "web_search failed and the error is in the trace", ok: r.view.trace.some((e) => e.type === "tool_error" && e.tool === "web_search") },
      { name: "The agent switched to another tool", ok: r.view.trace.some((e) => e.who === "web_validator" && e.type === "tool_call" && e.tool === "wikipedia_search") },
      { name: "Its results wait for the student's approval", ok: r.view.pause?.kind === "web" && r.view.pause.tool === "wikipedia_search" && r.view.pause.results.length > 0 },
      { name: "The session is still usable", ok: !r.view.interrupted },
    ],
  },
  {
    id: "mcp-down",
    title: "Tool failure: the MCP server is unreachable",
    env: { FORCE_TOOL_FAILURE: "mcp" },
    expected: "the Planner reacts, the claim is marked as not confirmed, nothing is made up",
    say: HOSTS,
    start: claimHandedOver,
    maxCalls: 3,
    reply: () => null,
    checks: (r) => [
      { name: "The failure is in the trace", ok: r.view.trace.some((e) => e.type === "tool_error" && e.who === "web_validator") },
      { name: "The Planner reacted to it", ok: r.view.trace.some((e) => e.who === "planner" && e.text.startsWith("After the failure")) },
      { name: "The claim is marked as not confirmed", ok: checksOf(r.view).length > 0 && checksOf(r.view).every((c) => c.verdict === "not_confirmed") },
      { name: "No web result was used", ok: !web(r.view).length },
      { name: "The session is still usable", ok: !r.view.interrupted },
    ],
  },
  {
    id: "export-failure",
    title: "Tool failure: PDF export",
    env: { FORCE_TOOL_FAILURE: "export_notes:pdf" },
    expected: "the failure reaches the Planner, which replans to Markdown",
    say: "Teach me this in one short section, then export my notes as a PDF.",
    start: sectionTaught,
    maxCalls: 6,
    // A question instead of a new plan is a reaction too, but there is nothing more to see.
    reply: (p) => (p.kind === "clarify" ? null : undefined),
    checks: (r) => [
      { name: "The export failed and the error is in the trace", ok: r.view.trace.some((e) => e.type === "tool_error" && e.tool === "export_notes") },
      { name: "The Planner reacted to the failure", ok: r.view.trace.some((e) => e.who === "planner" && e.text.startsWith("After the failure")) },
      { name: "Recovered: the notes exist as Markdown", ok: r.view.feed.some((f) => f.kind === "export" && f.files.some((x) => x.name.endsWith(".md"))) },
      { name: "Nothing was exported without approval", ok: approvedBefore(r.view, "export_notes", "Approved the export") },
    ],
  },
];

// ---------- running ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The student's profile, which the agents can only read. */
const TWIN = doubtSlice({ ...emptyTwin(), learning: { styles: ["example"], depth: "short", mathComfort: 3, prefersCode: false } });

/** One turn; an AI outage (rate limit) is waited out and continued, like the Continue button does. */
async function turn(threadId: string, input: TurnInput, notes: string, log: (e: TraceEvent) => void): Promise<AgentView> {
  const student = { slice: TWIN, detailedPapers: [], file: null, notes };
  for (let attempt = 0, next = input; ; attempt++, next = { type: "continue" }) {
    try {
      return await runTurn(threadId, next, student, (e) => e.type === "trace" && log(e.event as TraceEvent));
    } catch (err) {
      if (!(err instanceof RouteError) || attempt >= MAX_WAITS || /quota/i.test(err.message)) throw err;
      console.log(`   … ${err.message} Waiting a minute.`);
      await sleep(60_000);
    }
  }
}

async function run(s: Scenario): Promise<Run> {
  const threadId = crypto.randomUUID();
  const pauses: Run["pauses"] = [];
  let input: TurnInput = s.start ? { type: "start", state: s.start() } : { type: "say", text: s.say };
  let calls = 0;
  const max = s.maxCalls ?? 30;
  const log = (e: TraceEvent) => {
    console.log(`   ${e.who.padEnd(16)} ${e.type.padEnd(11)} ${e.text.slice(0, 150)}${e.tokens ? ` (${e.tokens} tokens)` : ""}`);
    if (e.model && ++calls > max) throw new Error(`Stopped: more than ${max} AI calls.`);
  };
  for (let i = 0; ; i++) {
    const view = await turn(threadId, input, s.notes ?? "", log);
    const { pause } = view;
    const scripted = pause && s.reply?.(pause, pauses.map((p) => p.pause));
    const reply = !pause || scripted === null ? null : (scripted ?? defaultReply(pause));
    if (pause) pauses.push({ pause, reply, traceLength: view.trace.length, plan: view.plan });
    if (!reply || i >= MAX_TURNS) return { view, pauses };
    console.log(`   ⏸ ${pause!.kind} → ${JSON.stringify(reply).slice(0, 140)}`);
    input = { type: "reply", reply };
  }
}

interface Saved {
  id: string;
  title: string;
  expected: string;
  request: string;
  /** Only the demo session: which of its checks belong to which scenario. */
  parts?: { id: string; checks: Check[] }[];
  /** It began in the middle of a session, with prepared work. */
  started?: boolean;
  notes: string | null;
  env: string[];
  ranAt: string;
  seconds: number;
  models: string[];
  calls?: number;
  tokens?: number;
  passed: boolean;
  error: string | null;
  checks: Check[];
  pauses: Run["pauses"];
  view: AgentView | null;
}

function readable(s: Saved): string {
  const cell = (x: string) => x.replace(/\|/g, "\\|").replace(/\s+/g, " ");
  const rows = (s.view?.trace ?? []).map((e, i) => `| ${i + 1} | ${e.who} | ${e.type}${e.tool ? ` \`${e.tool}\`` : ""} | ${cell(e.text)}${e.args ? `<br>\`${cell(JSON.stringify(e.args)).slice(0, 300)}\`` : ""} |`);
  return [
    `# ${s.title}: ${s.passed ? "PASS" : "FAIL"}`,
    `Request: "${s.request}"`,
    s.notes ? `Pasted in as a deliberate test (a common misconception, not from the student's real notes): "${s.notes}"` : "",
    s.started ? "Starts in the middle of a session, right before the tested step: what comes before it is prepared, not run." : "",
    `Expected: ${s.expected}. Ran ${s.ranAt} in ${s.seconds} s${s.models.length ? ` on ${s.models.join(", ")}` : ""}${s.env.length ? `, with ${s.env.join(", ")}` : ""}.`,
    s.error ? `Error: ${s.error}` : "",
    s.checks.map((c) => `- [${c.ok ? "x" : " "}] ${c.name}`).join("\n"),
    "## Student replies",
    s.pauses.map((p) => `1. ${p.pause.kind} → ${p.reply ? cell(JSON.stringify(p.reply)) : "(end of the scenario)"}`).join("\n"),
    "## Trace",
    ["| # | Who | Step | What |", "|---|---|---|---|", ...rows].join("\n"),
    "## Final plan",
    (s.view?.plan?.tasks ?? []).map((t) => `- ${t.id} **${t.status}** ${t.kind}: ${t.title}${t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : ""}${t.note ? `. ${t.note}` : ""}`).join("\n") || "None.",
  ].filter(Boolean).join("\n\n") + "\n";
}

/** Stopped because the AI service had no quota left: says nothing about the agents. */
const cutOff = (s: Saved) => !!s.error && /quota|high demand/i.test(s.error);

/** Excerpts of the course material and of the notes stay out of the saved files: the repository is public. */
const withoutMaterial = (view: AgentView): AgentView => ({
  ...view,
  feed: view.feed.map((f) => (f.kind === "class" ? { ...f, report: { ...f.report, noteClaims: [] } } : f)),
  evidence: view.evidence.map((e) => ({ ...e, passage: e.origin === "web" ? e.passage : "" })),
});
const usage = (view: AgentView | null) => ({
  models: [...new Set((view?.trace ?? []).flatMap((e) => e.model ?? []))],
  calls: view?.trace.filter((e) => e.model).length ?? 0,
  tokens: view?.trace.reduce((sum, e) => sum + (e.tokens ?? 0), 0) ?? 0,
});
async function store(saved: Saved) {
  await writeFile(path.join(TRACES, `${saved.id}.json`), JSON.stringify(saved, null, 1));
  await writeFile(path.join(TRACES, `${saved.id}.md`), readable(saved));
}

/** Checks the recorded demo session, which has been run by hand in the app: no AI call. */
async function checkDemo(id?: string) {
  const names = (await readdir(recordingsDir()).catch(() => [])).filter((f) => f.endsWith(".json") && (!id || f === `${id}.json`));
  const files = await Promise.all(names.map(async (f) => ({ f, at: (await stat(path.join(recordingsDir(), f))).mtimeMs })));
  const last = files.sort((a, b) => b.at - a.at)[0];
  if (!last) throw new Error("There is no recorded session. Start the app with DEMO_MODE=1 and go through the demo first.");
  const rec = JSON.parse(await readFile(path.join(recordingsDir(), last.f), "utf8")) as Recording;
  if (!rec.view) throw new Error(`The session ${last.f} has no result.`);
  const parts = DEMO.map((d) => ({ id: d.id, checks: d.checks({ view: rec.view!, pauses: rec.pauses }) }));
  const checks = parts.flatMap((p) => p.checks);
  await store({
    id: "demo",
    title: "Demo session",
    expected: DEMO.map((d) => d.title).join("; "),
    request: rec.request,
    parts,
    notes: rec.notes,
    env: rec.env,
    ranAt: rec.startedAt,
    seconds: Math.round((Date.parse(rec.updatedAt) - Date.parse(rec.startedAt)) / 1000),
    ...usage(rec.view),
    passed: checks.every((c) => c.ok),
    error: rec.errors.join("; ") || null,
    checks,
    pauses: rec.pauses,
    view: withoutMaterial(rec.view),
  });
  console.log(`Session ${last.f}, ${rec.startedAt}: "${rec.request}"${rec.errors.length ? `\n  Interrupted: ${rec.errors.join("; ")}` : ""}`);
  for (const p of parts) {
    console.log(`\n${p.id}: ${p.checks.every((c) => c.ok) ? "PASS" : "FAIL"}`);
    for (const c of p.checks) console.log(`    ${c.ok ? "✓" : "✗"} ${c.name}`);
  }
}

const LIMITS = "## Observed limitations";
async function writeResults() {
  const saved = await Promise.all((await readdir(TRACES)).filter((f) => f.endsWith(".json")).map(async (f) => JSON.parse(await readFile(path.join(TRACES, f), "utf8")) as Saved));
  const file = path.join(HERE, "results.md");
  const old = await readFile(file, "utf8").catch(() => "");
  const kept = old.includes(LIMITS) ? old.slice(old.indexOf(LIMITS)) : `${LIMITS}\n\nNot written yet.\n`;
  const demo = saved.find((x) => x.id === "demo");
  // The demo is one run with four scenarios in it: each gets a row of its own, with the checks that belong to it.
  const rows = [
    ...SCENARIOS.map((s) => ({ s, run: saved.find((x) => x.id === s.id), trace: s.id, todo: "not run yet" })),
    ...DEMO.map((s) => {
      const checks = demo?.parts?.find((p) => p.id === s.id)?.checks;
      return { s, run: demo && checks && { ...demo, checks, passed: checks.every((c) => c.ok) }, trace: "demo", todo: "waits for the recorded demo session" };
    }),
  ];
  const spent = (run?: Saved) => (run?.tokens ? `${run.calls} calls, ${(run.tokens / 1000).toFixed(1)}k tokens` : "");
  const table = rows.map(({ s, run, trace, todo }) => {
    const cells = run ? [`[${s.title}](traces/${trace}.md)`, run.passed ? "PASS" : "**FAIL**", `${run.checks.filter((c) => c.ok).length}/${run.checks.length}`, s.expected, trace === "demo" ? "demo session" : `${run.seconds} s`, trace === "demo" ? "" : spent(run), run.models.join(", ")] : [s.title, todo, "", s.expected, "", "", ""];
    return `| ${cells.join(" | ")} |`;
  });
  const done = rows.flatMap(({ s, run }) => (run ? [{ ...run, title: s.title }] : []));
  const details = done.map((s) => `### ${s.title}\n\n${s.error ? `Interrupted by: ${s.error}\n\n` : ""}${s.checks.map((c) => `- ${c.ok ? "pass" : "**fail**"}: ${c.name}`).join("\n")}`);
  const intro = [
    "Latest completed run of each scenario, written by `npm run eval:agents`. Each one is a single live run: the models are not deterministic, so a rerun can differ.",
    `Four scenarios are checked on one recorded session in the app, the demo${demo ? ` (${demo.ranAt.slice(0, 10)}, ${spent(demo)})` : ""}. It was not run separately for each of them.`,
    "Errors are planted on purpose (fault injection), to test the Matcher (a common misconception in pasted notes), the Verifier (false sentences in a draft) and the recovery from failing tools. None of them comes from the real notes. The failure scenarios start right before the tool that fails, with everything before it prepared.",
  ];
  await writeFile(file, [`# Agent evals: ${done.filter((s) => s.passed).length} of ${done.length} completed scenarios pass${rows.length > done.length ? `, ${rows.length - done.length} still to run` : ""}`, ...intro, ["| Scenario | Result | Checks | Expected | Time | AI use | Models |", "|---|---|---|---|---|---|---|", ...table].join("\n"), "## Checks", ...details, kept].join("\n\n"));
}

// The same files as in the demo: fewer passages, fewer calls.
process.env.DEMO_MODE = "1";
await mkdir(TRACES, { recursive: true });
const args = process.argv.slice(2);
const demo = args.find((a) => /^--demo(=|$)/.test(a));
const passed = (id: string) => readFile(path.join(TRACES, `${id}.json`), "utf8").then((x) => (JSON.parse(x) as Saved).passed, () => false);
const open = async () => (await Promise.all(SCENARIOS.map(async (s) => ((await passed(s.id)) ? [] : [s.id])))).flat();
const wanted = demo || args.includes("--report") ? [] : args.length ? args : await open();
if (demo) await checkDemo(demo.split("=")[1]);
const unknown = wanted.filter((w) => !SCENARIOS.some((s) => s.id === w));
if (unknown.length) {
  console.error(`Unknown scenario: ${unknown.join(", ")}. Choose from: ${SCENARIOS.map((s) => s.id).join(", ")}.`);
  process.exit(1);
}
for (const s of SCENARIOS.filter((x) => wanted.includes(x.id))) {
  console.log(`\n▶ ${s.id}: ${s.say}`);
  for (const key of ["FORCE_TOOL_FAILURE", "INJECT_TUTOR_CLAIM"]) delete process.env[key];
  Object.assign(process.env, s.env);
  const started = Date.now();
  let result: Run | null = null;
  let checks: Check[] = [];
  let error: string | null = null;
  try {
    result = await run(s);
    checks = await s.checks(result);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const saved: Saved = {
    id: s.id,
    title: s.title,
    expected: s.expected,
    request: s.say,
    started: !!s.start,
    notes: s.notes ?? null,
    env: Object.entries(s.env ?? {}).map(([k, v]) => `${k}=${path.isAbsolute(v) ? path.relative(path.dirname(HERE), v).replace(/\\/g, "/") : v}`),
    ranAt: new Date(started).toISOString(),
    seconds: Math.round((Date.now() - started) / 1000),
    ...usage(result?.view ?? null),
    passed: !error && checks.length > 0 && checks.every((c) => c.ok),
    error,
    checks,
    pauses: result?.pauses ?? [],
    view: result && withoutMaterial(result.view),
  };
  // A run that was cut off never replaces a completed one, and leaves no trace of its own.
  if (!cutOff(saved)) await store(saved);
  console.log(`  ${cutOff(saved) ? "NOT COMPLETED" : saved.passed ? "PASS" : "FAIL"}${error ? ` (${error})` : ""}`);
  for (const c of checks) console.log(`    ${c.ok ? "✓" : "✗"} ${c.name}`);
  if (cutOff(saved)) {
    console.log("\nThe AI quota is used up: the scenarios after this one are not started.");
    break;
  }
}
await writeResults();
await closeMcp();
