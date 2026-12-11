// Walks the real agent graph through its branches with a scripted stand-in for the model and for Qdrant: no AI quota,
// no keys. It tests the orchestration (who runs when, what waits for the student, what a decision changes), not how
// good the answers are: that is what run-scenarios.mts is for. Only the MCP search is real and needs the internet.
//   npm run test:agents

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { claimHandedOver, DEMO, sectionTaught } from "./checks.mts";
import { closeMcp } from "../src/lib/agents/mcp.ts";
import { recorded, type Recording } from "../src/lib/agents/record.ts";
import { runTurn, type TurnInput } from "../src/lib/agents/session.ts";
import type { AgentView, Pause, Reply } from "../src/lib/agents/types.ts";

process.env.GROQ_API_KEY = "test";
process.env.QDRANT_URL = "https://qdrant.test";
process.env.QDRANT_API_KEY = "test";
process.env.DEMO_MODE = "1";
process.env.AGENT_CACHE = "0";
for (const key of ["AGENT_MODEL", "GEMINI_API_KEY", "FORCE_TOOL_FAILURE", "INJECT_TUTOR_CLAIM"]) delete process.env[key];

// ---------- the stand-ins ----------

const TEXT = { L3: "FP16 uses 16 bits, that is 2 bytes of data, and is called half precision.", "N-intro-to-llm-s-ppt-1": "Continued pre-training updates all parameters of the model.", "B-ai-engineering-finetuning": "FP16 uses 2 bytes for each number, while FP32 uses 4 bytes for each number." };
const KIND = { L3: "transcript", "N-intro-to-llm-s-ppt-1": "notes", "B-ai-engineering-finetuning": "textbook" } as const;
type Key = keyof typeof TEXT;
const point = (source: Key) => ({ id: Object.keys(TEXT).indexOf(source) + 1, score: 0.9, payload: { id: source, source, kind: KIND[source], title: source, cite: source, section: null, page: 1, text: TEXT[source] } });

type Args = Record<string, unknown>;
const decision = (d: Args): Args => ({ reason: "r", decision: "continue", goal: { summary: "Number formats", topic: "number formats", depth: "short", is_lesson: true }, question: null, options: [], prepare: [], subject: null, claim: null, on_web: false, tasks: [], ...d });
const teach = (id: string, title: string, depends_on: string[] = []) => ({ id, title, kind: "teach", brief: title, topics: ["m1"], depends_on });
const exportAs = (format: string) => ({ id: "x", title: "Notes", kind: "export", brief: format, topics: [], depends_on: [] });

/** What the Planner decides next, in order. */
let planned: Args[] = [];
let calls: string[] = [];
let draft = "FP16 uses 2 bytes for each number [4].";
let checkVerdict: Args = {};
/** The model asks for another search although it has used them all: until it is told so ("until told"), or every time. */
let searchesAgain: "never" | "until told" | "always" = "never";
const TOLD = /can't use knowledge_base_search/;

function model(name: string, tools: string[], user: string): { json: Args } | { text: string } | { tool: string; args: Args } {
  calls.push(name || tools.join("|") || "tutor");
  if (searchesAgain !== "never" && /Your searches so far/.test(user) && !(searchesAgain === "until told" && TOLD.test(user))) return { tool: "knowledge_base_search", args: { queries: ["the same again"] } };
  if (name === "planner_decision") return { json: decision(planned.shift() ?? assert.fail(`Unplanned Planner call: ${/Task t\d+ .*failed.*|The student says.*|request:.*/.exec(user)?.[0]}`)) };
  if (name === "class_report")
    return {
      json: {
        topics: [{ title: "Formats", summary: "s", ids: [1] }],
        corrections: [{ id: 1, heard: "not in there", meant: "x" }],
        gaps: [{ point: "FP16 is half precision.", id: 1 }],
        note_claims: [{ id: 2, claim: "FP16 uses 4 bytes" }],
        contradictions: [{ topic: "FP16", notes_id: 2, notes_claim: "FP16 uses 4 bytes", lecture_id: 1, lecture_claim: "2 bytes" }],
      },
    };
  if (tools.includes("submit_verdicts")) {
    const sentences = [...user.matchAll(/^(\d+)\. (.*)$/gm)];
    return { tool: "submit_verdicts", args: { verdicts: sentences.map(([, s, t]) => (/2 bytes/.test(t!) ? { s: Number(s), verdict: "supported", id: 4, quote: "FP16 uses 2 bytes" } : { s: Number(s), verdict: "supported", id: 4, quote: "an invented quote from nowhere" })) } };
  }
  if (tools.includes("submit_claim_check")) return { tool: "submit_claim_check", args: checkVerdict };
  if (tools.includes("web_search")) return { tool: user.includes("web_search(") ? "wikipedia_search" : "web_search", args: { query: "half precision floating point format" } };
  if (tools.includes("report_resources")) return { tool: "report_resources", args: { topics: [{ title: "Formats", summary: "s", ids: [4] }] } };
  if (tools.includes("submit_topic_map")) return { tool: "submit_topic_map", args: { topics: [{ title: "Formats", summary: "s", ids: [1, 4], in_notes: "partly", gap: "g" }], conflicts: [{ topic: "FP16 size", a_id: 2, a_claim: "FP16 uses 4 bytes", b_id: 4, b_claim: "FP16 uses 2 bytes" }] } };
  if (tools.includes("knowledge_base_search")) return { tool: "knowledge_base_search", args: { queries: ["number formats"] } };
  if (tools.includes("export_notes")) return { tool: "export_notes", args: { title: "My notes", format: /markdown/.test(user.split("Task:")[1] ?? "") ? "markdown" : "pdf" } };
  return { text: draft };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://qdrant.test")) {
    const wanted = JSON.stringify(JSON.parse(String(init?.body)).filter ?? {});
    return reply({ result: { points: (Object.keys(TEXT) as Key[]).filter((k) => wanted.includes(`"${k}"`)).map(point) } });
  }
  if (!url.includes("api.groq.com")) return realFetch(input, init);
  const body = JSON.parse(String(init?.body)) as { messages: { content: string }[]; tools?: { function: { name: string } }[]; response_format?: { json_schema?: { name: string } } };
  const out = model(body.response_format?.json_schema?.name ?? "", (body.tools ?? []).map((t) => t.function.name), body.messages[1]!.content);
  // Like Groq: a call of a tool that the request doesn't offer is refused.
  if ("tool" in out && !body.tools?.some((t) => t.function.name === out.tool)) {
    const error = { message: `Tool call validation failed: attempted to call tool '${out.tool}' which was not in request.tools`, type: "invalid_request_error", code: "tool_use_failed", failed_generation: JSON.stringify({ name: out.tool, arguments: out.args }) };
    return new Response(JSON.stringify({ error }), { status: 400, headers: { "content-type": "application/json" } });
  }
  const message = "tool" in out ? { tool_calls: [{ id: "1", type: "function", function: { name: out.tool, arguments: JSON.stringify(out.args) } }] } : { content: "json" in out ? JSON.stringify(out.json) : out.text };
  return reply({ choices: [{ message }], usage: { total_tokens: 1 } });
};

// ---------- a student ----------

const student = { slice: null, detailedPapers: [], file: null, notes: "FP16 uses 4 bytes." };
function session() {
  const id = crypto.randomUUID();
  let view: AgentView;
  const turn = async (input: Parameters<typeof runTurn>[1], expected: Pause["kind"] | null) => {
    view = await runTurn(id, input, student, () => {});
    assert.equal(view.pause?.kind ?? null, expected, `paused at ${view.pause?.kind}; last steps: ${view.trace.slice(-4).map((t) => `${t.who}: ${t.text}`).join(" / ")}`);
    return view;
  };
  return { say: (text: string, expected: Pause["kind"] | null) => turn({ type: "say", text }, expected), reply: (reply: Reply, expected: Pause["kind"] | null) => turn({ type: "reply", reply }, expected) };
}
const ok: Reply = { action: "approve" };
const tasks = (v: AgentView) => v.plan!.tasks.map((t) => `${t.kind}:${t.status}`);
const taught = (v: AgentView) => v.feed.filter((f) => f.kind === "section");

// ---------- 1. the whole lesson, with every kind of intervention ----------
{
  const s = session();
  planned = [{ decision: "prepare", prepare: ["resources"], subject: "number formats" }];
  let v = await s.say("Teach me number formats", "conflict");
  assert.deepEqual(tasks(v), ["class:done", "resources:done", "match:done"], "pasted notes are always compared with the sources");
  const pause = v.pause as Extract<Pause, { kind: "conflict" }>;
  assert.equal(pause.conflicts.length, 1, "lecture and textbook contradict the same note: one question");
  assert.equal(pause.conflicts[0]!.b, 4, "the textbook page replaces the lecture as the other side");
  assert.equal(v.feed.find((f) => f.kind === "class")!.report.corrections.length, 0, "a correction that isn't in the transcript is dropped");

  // "Check it on the web": search, approve one result, verdict with a made-up quote = not confirmed.
  checkVerdict = { verdict: "supported", statement: "Yes.", id: 5, quote: "words that no result contains at all" };
  v = await s.reply({ action: "choose", choices: { [pause.conflicts[0]!.id]: "web" } }, "web");
  planned = [{ decision: "plan", tasks: [teach("a", "Section one"), teach("b", "Section two", ["a"]), teach("c", "Section three", ["b"]), exportAs("pdf")] }];
  v = await s.reply({ action: "edit", keep: [0] }, "plan");
  assert.equal(v.evidence.filter((e) => e.origin === "web").length, 1, "only the approved web result is evidence");
  assert.equal(v.feed.findLast((f) => f.kind === "check")!.check.verdict, "not_confirmed", "a verdict without a real quote decides nothing");
  assert.ok(!v.trace.some((t) => t.who === "tutor"), "nothing is taught before the plan is approved");

  // Drop a task by hand; the Verifier removes the sentence it can't find in the passages.
  draft = "FP16 uses 2 bytes for each number [4]. FP16 was invented on the moon [4]. So FP16 halves the 2 bytes of memory [4].";
  const third = (v.pause as Extract<Pause, { kind: "plan" }>).plan.tasks.find((t) => t.title === "Section three")!.id;
  v = await s.reply({ action: "edit", removeTasks: [third] }, "proceed");
  assert.ok(!v.plan!.tasks.some((t) => t.title === "Section three"));
  assert.equal(taught(v)[0]!.removed.length, 1);
  assert.ok(!taught(v)[0]!.markdown.includes("moon") && taught(v)[0]!.markdown.includes("halves"));

  // A question and a claim leave the plan alone.
  planned = [{ decision: "follow_up" }];
  v = await s.say("Why 2 bytes?", "proceed");
  assert.equal(taught(v).at(-1)!.title, "Your question");
  planned = [{ decision: "check_claim", claim: "FP16 uses 2 bytes." }];
  checkVerdict = { verdict: "supported", statement: "Yes, 2 bytes.", id: 4, quote: "FP16 uses 2 bytes for each number" };
  v = await s.say("Is FP16 really 2 bytes?", "proceed");
  assert.equal(v.feed.at(-1)!.kind, "check");
  assert.equal(v.plan!.tasks.filter((t) => t.kind === "teach" && t.status === "pending").length, 1);

  // Requirement change: revised, sent back once with feedback, then approved. Finished work stays.
  planned = [{ decision: "plan", tasks: [teach("n1", "Memory sums"), exportAs("pdf")] }];
  v = await s.say("Skip the rest, do memory sums instead", "plan");
  const diff = (v.pause as Extract<Pause, { kind: "plan" }>).diff!;
  assert.deepEqual([diff.removed.includes("Section two"), diff.added.includes("Memory sums"), diff.kept.includes("Section one")], [true, true, true]);
  planned = [{ decision: "plan", tasks: [teach("n1", "Memory sums for 7B"), exportAs("pdf")] }];
  v = await s.reply({ action: "edit", text: "for a 7B model" }, "plan");
  v = await s.reply(ok, "proceed");
  assert.equal(v.plan!.version, 2);
  assert.ok(v.plan!.tasks.some((t) => t.title === "Section one" && t.status === "done"));

  // The PDF can't be made: the Planner switches to Markdown, which needs approval again.
  process.env.FORCE_TOOL_FAILURE = "export_notes:pdf";
  v = await s.reply(ok, "export");
  planned = [{ decision: "plan", tasks: [exportAs("markdown")] }];
  v = await s.reply(ok, "plan");
  v = await s.reply(ok, "export");
  v = await s.reply(ok, null);
  delete process.env.FORCE_TOOL_FAILURE;
  assert.ok(v.feed.some((f) => f.kind === "export" && f.files[0]!.name.endsWith(".md")));
  assert.equal(planned.length, 0);
}

// ---------- 2. rejections, and a draft that doesn't hold up ----------
{
  const s = session();
  planned = [{ decision: "ask", goal: { summary: "unclear", topic: null, depth: null, is_lesson: true }, question: "Which topic?" }];
  let v = await s.say("teach me this", "clarify");
  assert.equal(v.plan, null);
  planned = [{ decision: "prepare", prepare: ["class", "resources", "match"] }];
  v = await s.reply({ action: "message", text: "Number formats, short" }, "conflict");
  planned = [{ decision: "plan", tasks: [teach("a", "Section one"), exportAs("pdf")] }];
  v = await s.reply({ action: "choose", choices: Object.fromEntries((v.pause as Extract<Pause, { kind: "conflict" }>).conflicts.map((c) => [c.id, "b"])) }, "plan");
  planned = [{ decision: "plan", tasks: [teach("a", "Another section"), exportAs("pdf")] }];
  v = await s.reply({ action: "reject", text: "Teach something else" }, "plan");
  assert.equal((v.pause as Extract<Pause, { kind: "plan" }>).plan.tasks.find((t) => t.kind === "teach")!.title, "Another section");

  // Nothing in the draft is supported: back to the Tutor once, then the section fails instead of being shown.
  draft = "All of this is made up [4].";
  calls = [];
  planned = [{ decision: "continue" }];
  v = await s.reply(ok, "export");
  assert.equal(calls.filter((c) => c === "tutor").length, 2, "one rewrite, no endless loop");
  assert.equal(taught(v).length, 0);
  v = await s.reply({ action: "reject" }, null);
  assert.ok(!v.feed.some((f) => f.kind === "export"));
}

// ---------- 3. the MCP server is down ----------
{
  process.env.FORCE_TOOL_FAILURE = "mcp";
  const s = session();
  checkVerdict = { verdict: "not_confirmed", statement: "Not covered." };
  planned = [{ decision: "check_claim", claim: "MCP hosts are servers." }, { decision: "continue" }];
  const v = await s.say("Are MCP hosts servers?", null);
  assert.equal(v.feed.findLast((f) => f.kind === "check")!.check.verdict, "not_confirmed");
  assert.equal(v.interrupted, false);
}

// ---------- 4. the same topic again: both analysts reuse their saved reports ----------
{
  delete process.env.FORCE_TOOL_FAILURE;
  delete process.env.AGENT_CACHE;
  process.env.AGENT_CACHE_DIR = await mkdtemp(path.join(tmpdir(), "agent-cache-"));
  const prepare = async (subject: string, notes = student.notes) => {
    calls = [];
    planned = [{ decision: "prepare", prepare: ["class", "resources", "match"], subject }];
    const v = await runTurn(crypto.randomUUID(), { type: "say", text: subject }, { ...student, notes }, () => {});
    const conflicts = (v.pause as Extract<Pause, { kind: "conflict" }>).conflicts;
    assert.ok(conflicts.every((c) => [c.a, c.b].every((n) => v.evidence.some((e) => e.n === n))), "saved reports point at passages of this session");
    return { v, analysed: calls.filter((c) => c === "class_report" || c.includes("report_resources")).length };
  };
  assert.equal((await prepare("number formats")).analysed, 2);
  const again = await prepare("Overview of number formats");
  assert.equal(again.analysed, 0, "no AI call for a topic that was analysed before");
  assert.deepEqual(tasks(again.v), ["class:done", "resources:done", "match:done"]);
  assert.equal((await prepare("number formats", "FP16 uses 8 bytes.")).analysed, 2, "other notes: analysed again");
  assert.equal((await prepare("LoRA adapters")).analysed, 2, "another topic: analysed");
  await rm(process.env.AGENT_CACHE_DIR, { recursive: true });
}

// ---------- 5. the failure scenarios of run-scenarios.mts, from their starting points ----------
{
  process.env.AGENT_CACHE = "0";
  const start = async (fail: string, input: TurnInput, replies: Reply[] = []) => {
    process.env.FORCE_TOOL_FAILURE = fail;
    calls = [];
    const id = crypto.randomUUID();
    let v = await runTurn(id, input, { ...student, notes: "" }, () => {});
    for (const reply of replies) v = await runTurn(id, { type: "reply", reply }, { ...student, notes: "" }, () => {});
    delete process.env.FORCE_TOOL_FAILURE;
    return v;
  };
  let v = await start("web_search", { type: "start", state: claimHandedOver() });
  assert.deepEqual([v.pause?.kind, v.pause?.kind === "web" && v.pause.tool, calls.length], ["web", "wikipedia_search", 2]);
  planned = [{ decision: "continue" }];
  v = await start("mcp", { type: "start", state: claimHandedOver() });
  assert.deepEqual([v.pause, calls.length, v.feed.findLast((f) => f.kind === "check")!.check.verdict], [null, 1, "not_confirmed"]);
  // A new lesson plan without any material would make no sense: it goes on instead.
  planned = [{ decision: "plan", tasks: [teach("a", "Hosts")] }];
  v = await start("mcp", { type: "start", state: claimHandedOver() });
  assert.equal(v.pause, null);
  planned = [{ decision: "plan", tasks: [exportAs("markdown")] }];
  v = await start("export_notes:pdf", { type: "start", state: sectionTaught() }, [ok, ok, ok]);
  assert.equal(calls.length, 3);
  assert.ok(v.feed.some((f) => f.kind === "export" && f.files[0]!.name.endsWith(".md")));
}

// ---------- 6. the demo session, recorded and checked like the real one ----------
{
  process.env.AGENT_RECORD_DIR = await mkdtemp(path.join(tmpdir(), "agent-demo-"));
  const id = crypto.randomUUID();
  const turn = (input: TurnInput) => recorded(id, input, student, () => runTurn(id, input, student, () => {}));
  const message = (text: string) => turn({ type: "say", text });
  const reply = (r: Reply) => turn({ type: "reply", reply: r });
  draft = "FP16 uses 2 bytes for each number [4].";
  planned = [
    { decision: "ask", goal: { summary: "unclear", topic: null, depth: null, is_lesson: true }, question: "Which topic?" },
    { decision: "prepare", prepare: ["class", "resources", "match"] },
    { decision: "plan", tasks: [teach("a", "FP32 and FP16"), exportAs("pdf")] },
    { decision: "check_claim", claim: "MCP hosts are MCP servers." },
    { decision: "plan", tasks: [{ ...exportAs("markdown"), title: "Notes as Markdown" }] },
  ];
  await message("teach me this");
  let v = await message("Number formats, one section, then a PDF");
  v = await reply({ action: "choose", choices: Object.fromEntries((v.pause as Extract<Pause, { kind: "conflict" }>).conflicts.map((c) => [c.id, "b"])) });
  await reply(ok);
  checkVerdict = { verdict: "not_confirmed", statement: "Not covered." };
  v = await message("Are MCP hosts MCP servers?");
  const first = (v.pause as Extract<Pause, { kind: "web" }>).results[0]!;
  checkVerdict = { verdict: "contradicted", statement: "No.", id: 5, quote: first.snippet.split(/\s+/).slice(0, 8).join(" ") };
  await reply({ action: "edit", keep: [0, 1] });
  await message("Markdown instead of the PDF");
  await reply(ok);
  v = await reply({ action: "edit", title: "My formats" });
  assert.equal(v.pause, null);
  const rec = JSON.parse(await readFile(path.join(process.env.AGENT_RECORD_DIR, `${id}.json`), "utf8")) as Recording;
  for (const part of DEMO) for (const check of part.checks({ view: rec.view!, pauses: rec.pauses })) assert.ok(check.ok, `${part.id}: ${check.name}`);
  await rm(process.env.AGENT_RECORD_DIR, { recursive: true });
}

// ---------- 7. found in the live demo: the Verifier wants to search again after its last search ----------
{
  const raw = /[{}]|tool_use_failed|request\.tools|invalid_request/;
  const chat = (v: AgentView) => JSON.stringify(v.feed.map((f) => (f.kind === "note" ? f.text : f.kind === "check" ? f.check.statement : ""))).replace(/\\"/g, "") + v.plan!.tasks.map((t) => t.note).join(" ");
  const openClaim = { verdict: "not_confirmed", statement: "Not covered." };

  // It is told that it has no searches left, hands in its verdict, and the claim goes on to the web.
  searchesAgain = "until told";
  checkVerdict = openClaim;
  let s = session();
  planned = [{ decision: "check_claim", claim: "MCP hosts are MCP servers." }];
  let v = await s.say("Are MCP hosts the same as MCP servers?", "web");
  assert.deepEqual(tasks(v), ["check:done", "web_check:running"]);
  assert.equal(v.trace.filter((t) => t.type === "tool_call" && t.tool === "knowledge_base_search").length, 1, "the extra search isn't run");
  assert.ok(!v.trace.some((t) => t.type === "tool_error"));

  // It doesn't listen at all: the check fails, and the claim still reaches the Web Validator. No extra Planner call.
  searchesAgain = "always";
  s = session();
  planned = [{ decision: "check_claim", claim: "MCP hosts are MCP servers." }];
  v = await s.say("Are MCP hosts the same as MCP servers?", "web");
  assert.deepEqual(tasks(v), ["check:failed", "web_check:running"]);
  assert.ok(!raw.test(chat(v).replace(/^\[|\]$/g, "")), `no raw error in the chat: ${chat(v)}`);
  // Turned down, so it stays open. Asked again with "on the web": straight to the Web Validator.
  v = await s.reply({ action: "reject" }, null);
  planned = [{ decision: "check_claim", claim: "MCP hosts are MCP servers.", on_web: true }];
  calls = [];
  v = await s.say("Please check that on the web.", "web");
  assert.ok(!calls.some((c) => c.includes("submit_claim_check") || c.includes("knowledge_base_search")), "the course material isn't searched again");

  // The same for the Resource Analyst.
  searchesAgain = "until told";
  s = session();
  planned = [{ decision: "prepare", prepare: ["resources"], subject: "number formats" }];
  v = await s.say("Number formats", "conflict");
  assert.ok(tasks(v).includes("resources:done") && !v.trace.some((t) => t.type === "tool_error"));
  searchesAgain = "never";
}

await closeMcp();
console.log("All flow checks passed.");
