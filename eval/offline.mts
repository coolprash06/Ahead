// Checks of the plain-code parts of the agent mode: no AI, no network, no keys.
//   npm run test:agents

import assert from "node:assert/strict";
import { sameTopic, topicWords } from "../src/lib/agents/cache.ts";
import { evaluate } from "../src/lib/agents/calculate.ts";
import { joinDraft, splitDraft } from "../src/lib/agents/draft.ts";
import { addCheck, addPreparation, buildPlan, diffPlans, nextTask, setTask, type DraftTask } from "../src/lib/agents/plan.ts";
import { cleanCitations, quoteFound, statedIn } from "../src/lib/agents/state.ts";
import type { Evidence, MapTopic, Plan } from "../src/lib/agents/types.ts";
import { settleClaim } from "../src/lib/agents/verifier.ts";

const passage = (n: number, text: string): Evidence => ({ n, id: String(n), origin: "textbook", label: `P${n}`, section: null, passage: "", text, source: "", page: null, url: null });

// calculate
assert.equal(evaluate("7e9 * 2 / 1e9"), 14);
assert.equal(evaluate("7,000,000,000 × 2 ÷ 10^9"), 14);
assert.equal(evaluate("14 + 42"), 56);
assert.equal(evaluate("-(2 + 3) * 2"), -10);
assert.equal(evaluate("2 ^ 3 ^ 2"), 512);
for (const bad of ["process.exit()", "2 +", "1/0", "7B * 2", "", "constructor"]) assert.throws(() => evaluate(bad), Error, bad);

// draft: every sentence can be taken out on its own
const text = "Intro sentence one [1]. MCP is, e.g. Claude, a protocol.\n\nThe parts are:\n\n- Hosts run the app [2]. They are big.\n- Servers offer tools [3].\n\n```\nx = 1\n```\n\n## Empty\n\nLast one.";
const d = splitDraft(text);
assert.deepEqual(d.texts.slice(0, 5), ["Intro sentence one [1].", "MCP is, e.g. Claude, a protocol.", "The parts are:", "Hosts run the app [2].", "They are big."]);
assert.equal(joinDraft(d, d.texts, new Set()), text);
const without = joinDraft(d, d.texts, new Set([2, 5, 6, 8]));
assert.equal(without, "Intro sentence one [1].\n\nThe parts are:\n\n- Hosts run the app [2].\n\n```\nx = 1\n```");
assert.equal(joinDraft(splitDraft("A fact.\n\nThe parts:\n- one\n- two"), ["A fact.", "The parts:", "one", "two"], new Set([3, 4])), "A fact.");

// quotes: small differences are fine, inventions aren't
const e = passage(4, "FP32 uses 32 bits (4 bytes) to represent a number, while FP16 uses 16 bits (2 bytes) and is called half precision.");
assert.ok(quoteFound("FP16 uses 16 bits (2 bytes)", e));
assert.ok(quoteFound("fp16 uses 16 bits, 2 bytes, called half precision", e));
assert.ok(!quoteFound("MCP hosts are the same as servers", e));
assert.ok(!quoteFound("", e));
assert.ok(statedIn("16-bit (half precision, 2 bytes) [4]", e));
assert.ok(!statedIn("16-bit (half precision, 4 bytes, 10 exponent bits) [4]", e)); // a number that isn't there
assert.ok(!statedIn("FP16 was invented by Google for training on TPUs", e));
assert.equal(settleClaim("x", { verdict: "supported", statement: "Yes.", id: 4, quote: "a sentence that is not there at all" }, [e], "verifier").verdict, "not_confirmed");
assert.deepEqual(settleClaim("x", { verdict: "supported", statement: "Yes.", id: 4, quote: "FP16 uses 16 bits" }, [e], "verifier"), { claim: "x", verdict: "supported", statement: "Yes. [4]", citations: [4], by: "verifier" });
assert.deepEqual(cleanCitations("A [1, 9]. B【2】.", [1, 2]), { text: "A [1]. B [2].", used: [1, 2] });

// saved reports: the same topic in other words, but not a narrower or wider one
const same = (a: string, b: string) => sameTopic(topicWords(a), topicWords(b));
assert.ok(same("fine-tuning and quantization", "Short overview of quantization and fine-tuning for LLMs"));
assert.ok(!same("fine-tuning and quantization", "fine-tuning"));
assert.ok(!same("the main concepts", "an overview"));

// plan: preparation first, finished work stays, new work gets its own id
const map: MapTopic[] = [1, 2].map((i) => ({ id: `m${i}`, title: `Topic ${i} memory`, summary: "", evidence: [i], inNotes: null, gap: null }));
let plan: Plan = addPreparation(null, ["match", "class", "resources"], "quantization");
assert.deepEqual(plan.tasks.map((t) => t.kind), ["class", "resources", "match"]);
for (const id of ["t1", "t2", "t3"]) {
  assert.equal(nextTask(plan)?.id, id);
  plan = setTask(plan, id, { status: "done" });
}
const draft = (id: string, kind: DraftTask["kind"], title: string, depends_on: string[] = [], topics = ["m1"]): DraftTask => ({ id, kind, title, brief: title, topics: kind === "teach" ? topics : [], depends_on });
const v1 = buildPlan([draft("t1", "teach", "Formats"), draft("b", "teach", "Memory", ["t1", "nope"], ["m2", "m9"]), draft("c", "export", "Notes")], plan, map, "g", "r", 1);
assert.deepEqual(v1.tasks.slice(3).map((t) => [t.id, t.dependsOn, t.topics]), [["t4", ["t3"], ["m1"]], ["t5", ["t3", "t4"], ["m2"]], ["t6", ["t4", "t5"], []]]);
assert.equal(diffPlans(plan, v1), null);
const running = setTask(v1, "t4", { status: "done" });
const v2 = buildPlan([draft("t4", "teach", "Another section"), draft("t6", "export", "Notes")], running, map, "g", "r", 2);
assert.deepEqual(v2.tasks.filter((t) => t.status === "pending").map((t) => t.title), ["Another section", "Notes"]);
assert.ok(v2.tasks.some((t) => t.id === "t4" && t.status === "done" && t.title === "Formats"));
assert.deepEqual(diffPlans(running, v2)?.removed, ["Memory"]);
const checked = addCheck(running, "web_check", "Is it true?", ["t4"]);
assert.equal(nextTask(checked)?.kind, "web_check");
// Circular dependencies don't block the plan, and an export of nothing is dropped.
assert.ok(nextTask(buildPlan([draft("x", "teach", "X", ["y"]), draft("y", "teach", "Y", ["x"])], plan, map, "g", "r", 1)));
assert.equal(buildPlan([draft("x", "export", "Notes")], plan, map, "g", "r", 1).tasks.filter((t) => t.kind === "export").length, 0);

console.log("All offline checks passed.");
