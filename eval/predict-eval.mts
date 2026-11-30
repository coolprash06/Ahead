// Exam predictor evaluation: leave-one-paper-out + a time-ordered check.
// Reads only the committed predictions JSON (question references + lecture emphasis), so it makes no AI or
// Qdrant calls:   npx tsx eval/predict-eval.mts
//
// For each held-out paper: score the topics from the OTHER papers + the course material, take the top k
// (k = number of distinct lecture topics the held-out paper actually asked), and count how many of those
// k were really asked ("topic hit rate"). Baselines on the same folds:
//   frequency only  rank by how many of the other papers asked the topic (ties split evenly = expected value)
//   random          expected hit rate of k random topics = k / number of topics
//   material only   our emphasis + notes signals alone (no past papers)
// Also reported: share of the held-out paper's (matched) marks that fall on the top-k topics.

import { readFile, writeFile } from "node:fs/promises";
import { scoreTopics, type PredictionFile, type Signals } from "../src/lib/predict/score";

const DEFAULT = "src/lib/rag/generated/predictions-intro-to-llms.json";
const FILE = process.argv[2] ?? DEFAULT; // another file (e.g. synthetic test data): printed only, not saved
const OUT = "eval/results/predict-eval.md";
const p = JSON.parse(await readFile(FILE, "utf8")) as PredictionFile;
const topicNames = Object.keys(p.emphasis);
if (p.exams.length < 2 || !topicNames.length) throw new Error("Run `npm run predict` first (needs >= 2 papers).");

const ONLY = (k: keyof Signals): Signals => ({ frequency: 0, recency: 0, emphasis: 0, coverage: 0, [k]: 1 });
const MATERIAL: Signals = { frequency: 0, recency: 0, emphasis: 0.75, coverage: 0.25 };

/** Expected number of `hidden` topics in the top k by score, splitting ties at the cut-off evenly. */
function expectedHits(scores: Map<string, number>, hidden: Set<string>, k: number): number {
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const cut = sorted[k - 1]?.[1] ?? -Infinity;
  const above = sorted.filter(([, s]) => s > cut);
  const tied = sorted.filter(([, s]) => s === cut);
  const slots = k - above.length;
  const hitsAbove = above.filter(([t]) => hidden.has(t)).length;
  const hitsTied = tied.filter(([t]) => hidden.has(t)).length;
  return hitsAbove + (tied.length ? (hitsTied * slots) / tied.length : 0);
}

function expectedMarks(scores: Map<string, number>, marksBy: Map<string, number>, k: number): number {
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const cut = sorted[k - 1]?.[1] ?? -Infinity;
  const above = sorted.filter(([, s]) => s > cut);
  const tied = sorted.filter(([, s]) => s === cut);
  const slots = k - above.length;
  const m = (t: string) => marksBy.get(t) ?? 0;
  return above.reduce((a, [t]) => a + m(t), 0) + (tied.length ? (tied.reduce((a, [t]) => a + m(t), 0) * slots) / tied.length : 0);
}

interface Row {
  fold: string;
  k: number;
  matchedShare: number;
  model: number;
  freq: number;
  material: number;
  random: number;
  modelMarks: number;
  freqMarks: number;
}

function fold(name: string, testId: string, trainIds: string[]): Row | null {
  const train = p.exams.filter((e) => trainIds.includes(e.id));
  const test = p.exams.find((e) => e.id === testId)!;
  const testRefs = p.refs.filter((r) => r.exam === testId);
  const hidden = new Set(testRefs.map((r) => r.topic).filter((t): t is string => !!t));
  if (!hidden.size) return null;
  const marksBy = new Map<string, number>();
  for (const r of testRefs) if (r.topic) marksBy.set(r.topic, (marksBy.get(r.topic) ?? 0) + (r.marks ?? 0));
  const matchedMarks = [...marksBy.values()].reduce((a, x) => a + x, 0);
  const allMarks = testRefs.reduce((a, r) => a + (r.marks ?? 0), 0) || 1;
  const k = hidden.size;
  const run = (weights?: Signals) =>
    new Map(scoreTopics({ exams: train, refs: p.refs, emphasis: p.emphasis, topicNames, weights }).topics.map((t) => [t.name, t.score]));
  const full = run();
  const freq = run(ONLY("frequency"));
  const mat = run(MATERIAL);
  return {
    fold: `${name}: ${test.label}`,
    k,
    matchedShare: matchedMarks / allMarks,
    model: expectedHits(full, hidden, k) / k,
    freq: expectedHits(freq, hidden, k) / k,
    material: expectedHits(mat, hidden, k) / k,
    random: k / topicNames.length,
    modelMarks: matchedMarks ? expectedMarks(full, marksBy, k) / matchedMarks : 0,
    freqMarks: matchedMarks ? expectedMarks(freq, marksBy, k) / matchedMarks : 0,
  };
}

const sorted = [...p.exams].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
const loo = sorted.map((e) => fold("Leave-one-out", e.id, sorted.filter((x) => x.id !== e.id).map((x) => x.id)));
const latest = sorted.at(-1)!;
const timed = fold("Time-ordered", latest.id, sorted.slice(0, -1).map((x) => x.id));
const rows = loo.filter((r): r is Row => !!r);
const skipped = loo.length - rows.length;

const pct = (x: number) => `${Math.round(x * 100)}%`;
const mean = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0) / (rows.length || 1);
const line = (r: Row) =>
  `| ${r.fold} | ${r.k} | ${pct(r.matchedShare)} | **${pct(r.model)}** | ${pct(r.freq)} | ${pct(r.material)} | ${pct(r.random)} | ${pct(r.modelMarks)} | ${pct(r.freqMarks)} |`;
const md = [
  `# Exam predictor evaluation (Intro to LLMs)`,
  ``,
  `Generated ${new Date().toISOString().slice(0, 10)} by \`eval/predict-eval.mts\` from ${p.exams.length} past papers and ${topicNames.length} lecture topics.`,
  ``,
  `Topic hit rate = share of the top-k predicted topics that the held-out paper really asked (k = number of distinct lecture topics it asked).`,
  ``,
  `| Held-out paper | k | Marks on lecture topics | Our model | Frequency only | Material only | Random | Marks covered (ours) | Marks covered (freq.) |`,
  `|---|---|---|---|---|---|---|---|---|`,
  ...rows.map(line),
  `| **Mean of ${rows.length} folds** | | | **${pct(mean((r) => r.model))}** | ${pct(mean((r) => r.freq))} | ${pct(mean((r) => r.material))} | ${pct(mean((r) => r.random))} | ${pct(mean((r) => r.modelMarks))} | ${pct(mean((r) => r.freqMarks))} |`,
  ...(timed ? [line(timed)] : []),
  ``,
  `Notes (small sample, read with care):`,
  `- Only ${p.exams.length} papers: one topic more or less changes a fold by ${rows.length ? pct(1 / Math.max(...rows.map((r) => r.k))) : "?"}-${rows.length ? pct(1 / Math.min(...rows.map((r) => r.k))) : "?"}. Treat differences of a few points as noise.`,
  `- Leave-one-out also trains on papers set AFTER the held-out one; the time-ordered row (predict the latest paper from the earlier ones only) is the realistic setting.`,
  `- Only questions mapped to a lecture topic are scored; "Marks on lecture topics" shows how much of each paper that is.${skipped ? ` ${skipped} fold(s) had no lecture-topic questions and were skipped.` : ""}`,
  `- "Material only" uses no past papers: it shows what the lectures, slides and notes alone predict.`,
  `- Question-to-topic mapping was done by gpt-oss-120b and spot-checked, not hand-labelled.`,
  ``,
];
if (FILE === DEFAULT) await writeFile(OUT, md.join("\n"));
console.log(md.join("\n"));
