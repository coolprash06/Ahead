// Handout extraction accuracy (PRD section 4).
//
// For every data/handouts/<name>.pdf with a hand-checked <name>.truth.json,
// run live extraction RUNS times and compare each graded component against
// the truth: found, weightage, date (TBA must come back as null, never a
// guess). Also measures the deterministic row check (rowIssues): how many
// wrong rows it flags for the student, and how many correct rows it flags
// by mistake. The placeholder sample handout is reported separately.
//
// Run: npx tsx --env-file=.env.local eval/extract-eval.mts
// Writes eval/results/extraction.md (or extraction-<model>.md when GROQ_MODEL is set)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// Measure the primary model only: no retry / 20b fallback / cache (see src/lib/llm.ts).
process.env.LLM_NO_FALLBACK ??= "1";
import { extractHandout, pdfToText } from "../src/lib/ai/handout.ts";
import { rowIssues, toDraft, type DraftComponent } from "../src/lib/importHandout.ts";

const RUNS = Number(process.env.RUNS ?? 3);
const TODAY = "2026-12-01";
// Groq free tier: 8k tokens/min, ~3.5k per extraction. Space calls out so the
// SDK never sits in a rate-limit retry (which would distort latency).
const GAP_MS = Number(process.env.GAP_MS ?? 30000);
const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

interface Truth {
  courseCode: string;
  components: { name: string; kind: string; weightage: number; date: string | null }[];
}

const cases: { name: string; pdf: string; truth: string; real: boolean }[] = [];
for (const f of readdirSync("data/handouts").filter((f) => f.endsWith(".pdf")).sort()) {
  const truth = `data/handouts/${f.replace(/\.pdf$/, ".truth.json")}`;
  if (existsSync(truth)) cases.push({ name: f, pdf: `data/handouts/${f}`, truth, real: true });
  else console.warn(`skip ${f}: no ${truth}`);
}
cases.push({ name: "sample-handout.pdf (placeholder)", pdf: "public/sample-handout.pdf", truth: "eval/sample-handout.truth.json", real: false });

/** Pair each truth component with an extracted one of the same kind, in handout order. */
function match(truth: Truth["components"], got: DraftComponent[]) {
  const used = new Set<number>();
  return truth.map((t) => {
    let j = got.findIndex((g, i) => !used.has(i) && g.kind === t.kind);
    if (j < 0) j = got.findIndex((g, i) => !used.has(i) && norm(g.name) === norm(t.name));
    if (j >= 0) used.add(j);
    return { t, g: j >= 0 ? got[j]! : null };
  });
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

type Agg = { rows: number; found: number; weight: number; date: number; exact: number; extra: number; wrong: number; caught: number; correct: number; falseFlags: number; sum100: number; runs: number; failed: number; ms: number[] };
const zero = (): Agg => ({ rows: 0, found: 0, weight: 0, date: 0, exact: 0, extra: 0, wrong: 0, caught: 0, correct: 0, falseFlags: 0, sum100: 0, runs: 0, failed: 0, ms: [] });

const perCase: { name: string; real: boolean; a: Agg; errors: string[] }[] = [];
let first = true;
for (const c of cases) {
  const truth = JSON.parse(readFileSync(c.truth, "utf8")) as Truth;
  const text = await pdfToText(new Uint8Array(readFileSync(c.pdf)));
  const a = zero();
  const errors: string[] = [];
  for (let r = 0; r < RUNS; r++) {
    if (!first) await new Promise((res) => setTimeout(res, GAP_MS));
    first = false;
    a.runs++;
    let out: Awaited<ReturnType<typeof extractHandout>>;
    try {
      out = await extractHandout(text, TODAY);
    } catch (e) {
      // A failed call is a failed run: every component counts as missed.
      a.failed++;
      a.rows += truth.components.length;
      a.wrong += truth.components.length;
      const msg = e instanceof Error ? e.message.slice(0, 120) : String(e);
      errors.push(`run ${r + 1}: call failed (${msg})`);
      console.log(`${c.name} run ${r + 1}: FAILED ${msg}`);
      continue;
    }
    const got = toDraft(out.data).components;
    a.ms.push(out.ms);
    const pairs = match(truth.components, got);
    a.extra += got.length - pairs.filter((p) => p.g).length;
    const total = got.reduce((x, g) => x + g.weightage, 0);
    if (Math.abs(total - 100) <= 0.5) a.sum100++;
    for (const { t, g } of pairs) {
      a.rows++;
      if (!g) {
        errors.push(`run ${r + 1}: missed ${t.name}`);
        a.wrong++;
        continue;
      }
      a.found++;
      const wOk = g.weightage === t.weightage;
      const dOk = (g.date || null) === t.date;
      if (wOk) a.weight++;
      if (dOk) a.date++;
      const flagged = rowIssues(g).length > 0;
      if (wOk && dOk) {
        a.exact++;
        a.correct++;
        if (flagged) {
          a.falseFlags++;
          errors.push(`run ${r + 1}: ${t.name} correct but flagged (${rowIssues(g).join("; ")}); quote: "${g.sourceQuote}"`);
        }
      } else {
        a.wrong++;
        if (flagged) a.caught++;
        errors.push(`run ${r + 1}: ${t.name}: got ${g.weightage}% / ${g.date || "TBA"}, expected ${t.weightage}% / ${t.date ?? "TBA"}${flagged ? " (flagged)" : " (NOT flagged)"}`);
      }
    }
    console.log(`${c.name} run ${r + 1}: ${out.model} ${out.ms}ms, ${got.length} components, sum ${total}%`);
  }
  perCase.push({ name: c.name, real: c.real, a, errors });
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "n/a");
const sum = (xs: Agg[]): Agg => xs.reduce((x, y) => { const o = zero(); for (const k of Object.keys(o) as (keyof Agg)[]) (o as Record<string, unknown>)[k] = k === "ms" ? [...x.ms, ...y.ms] : (x[k] as number) + (y[k] as number); return o; }, zero());
const row = (name: string, a: Agg, components = a.rows / Math.max(1, a.runs)) =>
  `| ${name} | ${components} | ${pct(a.found, a.rows)} | ${pct(a.weight, a.rows)} | ${pct(a.date, a.rows)} | ${pct(a.exact, a.rows)} | ${a.extra} | ${pct(a.sum100, a.runs)} | ${a.wrong ? `${a.caught}/${a.wrong}` : "-"} | ${a.falseFlags}/${a.correct} | ${a.failed}/${a.runs} | ${Math.round(a.ms.reduce((x, y) => x + y, 0) / Math.max(1, a.ms.length))} ms |`;

const real = perCase.filter((c) => c.real);
const lines = [
  `# Handout extraction accuracy`,
  ``,
  `Live runs on ${TODAY} reference date, ${RUNS} runs per handout (model: ${MODEL}, temperature 0), calls spaced ${GAP_MS / 1000}s apart so latency excludes rate-limit waits.`,
  `Truth files are hand-checked against each PDF's evaluation scheme. A TBA date counts as correct only if the extractor returns no date.`,
  ``,
  `| Handout | Components | Found | Weightage correct | Date correct | Row fully correct | Extra rows | Weights sum to 100% | Wrong rows flagged by check | Correct rows falsely flagged | Failed calls | Avg latency |`,
  `|---|---|---|---|---|---|---|---|---|---|---|---|`,
  ...perCase.map((c) => row(c.name, c.a)),
  ...(real.length > 1 ? [row(`**All real handouts (${real.length})**`, sum(real.map((c) => c.a)), real.reduce((x, c) => x + c.a.rows / Math.max(1, c.a.runs), 0))] : []),
  ``,
  `## Errors`,
  ...(perCase.flatMap((c) => c.errors.map((e) => `- ${c.name}: ${e}`)).length ? perCase.flatMap((c) => c.errors.map((e) => `- ${c.name}: ${e}`)) : ["- none"]),
  ``,
];
mkdirSync("eval/results", { recursive: true });
const outFile = `eval/results/extraction${process.env.GROQ_MODEL ? "-" + MODEL.split("/").pop() : ""}.md`;
writeFileSync(outFile, lines.join("\n"));
console.log("wrote", outFile);
console.log("\n" + lines.join("\n"));
