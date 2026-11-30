// Exam question predictor pipeline (one command).
//
//   npm run predict                 (Intro to LLMs)
//   npm run predict -- os           (any subject: id or folder name, e.g. os, popl / ppl, toc)
//   npm run predict -- --dry-run    (split papers + read headers only: no AI, no Qdrant)
//   npm run predict -- --no-generate  (extract + score only)
//   npm run predict -- --regen      (re-generate predicted questions even if cached)
//
// 1. Past papers: data/courses/<dir>/past-papers/*.pdf (older location data/past-papers/<dir>/ still read) (any name; "<name>-key.pdf" = that paper's answer key).
//    Each PDF is split into exams; exam type, semester, date and marks come from the header.
// 2. Every question extracted + mapped to the course topics (build model: BUILD_MODEL, else Gemini Flash;
//    one call per exam).
//    Cached in data/past-papers/<dir>/.cache/ (gitignored: question text never leaves this machine via git).
// 3. Lecture emphasis + notes coverage per topic, from the Qdrant payloads (chunks, sessions, cue phrases).
// 4. Topic scores with reasons (src/lib/predict/score.ts).
// 5. Predicted questions for the top topics (build model, one call per topic), in the professor's style,
//    grounded in retrieved course material, with a model answer + citations. Cached.
// 6. Writes src/lib/rag/generated/predictions-<dir>.json: scores, reasons, question REFERENCES
//    (exam + number + marks + type + topic; no past-paper text) and the generated questions.

import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BUILD_MODEL, extractJson, isDailyQuotaMessage } from "../src/lib/llm";
import { extractQuestions, pdfPagesRaw, splitExams, toRef, type ExtractedQuestion, type RawExam } from "../src/lib/predict/extract";
import { QTYPES, scoreTopics, WEIGHTS, type Emphasis, type ExamMeta, type PredictedQuestion, type PredictionFile, type TopicScore } from "../src/lib/predict/score";
import { MATERIAL, resolveCourseId } from "../src/lib/rag/courses";
import { hybridSearch, scrollAll } from "../src/lib/rag/qdrant";

process.env.LLM_NO_FALLBACK = "1"; // never silently swap models for the committed output
const EXTRACT_VERSION = "x1";
const GEN_VERSION = "g1";
const GENERATE_TOP = 5;
const COURSE_TITLE: Record<string, string> = { llm: "BITS F471 Introduction to Large Language Models" }; // others: MATERIAL[id].title
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const MODEL = BUILD_MODEL; // BUILD_MODEL, else GROQ_BUILD_MODEL, else Gemini Flash (GEMINI_MODEL)
const CUE = /\b(very important|important|exam|will (?:come|be asked)|remember (?:this|that)|key (?:point|idea|concept|takeaway)|must know|make sure you|focus on|takeaways?)\b/gi;

async function patient<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (i >= 5 || isDailyQuotaMessage(msg)) throw err;
      console.log(`  ${label}: ${msg.slice(0, 160)}; waiting 25s (rate limit)…`);
      await sleep(25_000);
    }
  }
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  return JSON.parse(await readFile(file, "utf8").catch(() => JSON.stringify(fallback))) as T;
}

// ---------- 3. emphasis from the index ----------

interface ChunkP {
  kind: string;
  source: string;
  title: string;
  lecture: number | null;
  text: string;
  topics: string[];
}

async function emphasisFor(collection: string, courseId: string, topicNames: string[]): Promise<Record<string, Emphasis>> {
  const pts = await scrollAll<ChunkP>(collection, courseId, ["kind", "source", "title", "lecture", "text", "topics"]);
  const session = (p: ChunkP) => (p.kind === "transcript" ? `Lecture ${p.lecture}` : p.kind === "tutorial" ? `${p.title} tutorial` : `${p.title} slides`);
  const out: Record<string, Emphasis> = {};
  for (const name of topicNames) {
    const mine = pts.map((p) => p.payload).filter((p) => p.topics?.includes(name));
    const taught = mine.filter((p) => p.kind === "transcript" || p.kind === "slides" || p.kind === "tutorial");
    const notes = mine.filter((p) => p.kind === "notes" || p.kind === "image");
    const cueBy = new Map<string, number>();
    for (const p of taught) {
      const n = (p.text.match(CUE) ?? []).length;
      if (n) cueBy.set(session(p), (cueBy.get(session(p)) ?? 0) + n);
    }
    const order = (xs: string[]) => [...new Set(xs)].sort((a, b) => (a.startsWith("Lecture") === b.startsWith("Lecture") ? a.localeCompare(b, undefined, { numeric: true }) : a.startsWith("Lecture") ? -1 : 1));
    out[name] = {
      chunks: taught.length,
      sessions: order(taught.map(session)),
      cues: [...cueBy.values()].reduce((a, x) => a + x, 0),
      cueSessions: [...cueBy.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s),
      notes: notes.length,
      noteTitles: [...new Set(notes.map((p) => p.title))],
    };
  }
  return out;
}

// ---------- 5. predicted questions ----------

const Generated = z.object({
  questions: z.array(
    z.object({
      text: z.string().describe("the question as it would be printed on the paper (MCQ: include the options A-D)"),
      type: z.enum(QTYPES),
      marks: z.number(),
      model_answer: z.string().describe("what the marker expects: concise points with the mark split, max 140 words, cite excerpts as [n]"),
      citations: z.array(z.number().int()).describe("excerpt numbers the model answer uses (at least one)"),
      styled_on: z.string().nullable().describe("the past question you imitated, e.g. 'Comprehensive, Jun 2026 Q2.c', or null"),
    }),
  ),
});

interface Cite {
  cite: string;
  text: string;
  weight?: number;
}

async function generateFor(
  t: TopicScore,
  summary: string,
  courseTitle: string,
  collection: string,
  courseId: string,
  all: { q: ExtractedQuestion; exam: ExamMeta }[],
  anyKey: boolean,
): Promise<{ data: PredictedQuestion[] }> {
  const hits = await hybridSearch<Cite>(collection, courseId, `${t.name}. ${summary}`.slice(0, 400), 4);
  const excerpts = hits.map((h, i) => `[${i + 1}] ${h.payload.cite}\n${h.payload.text.split(/\s+/).slice(0, 130).join(" ")}`).join("\n\n");
  const fmt = (x: { q: ExtractedQuestion; exam: ExamMeta }) =>
    `- (${x.exam.label} ${x.q.q}, ${x.q.marks ?? "?"}M, ${x.q.type}) ${x.q.text}${x.q.answer ? `\n  Key: ${x.q.answer}` : ""}`;
  const onTopic = all.filter((x) => x.q.topic === t.name).slice(0, 3);
  // Style samples from the rest of the paper: one per type, longest-mark first.
  const seen = new Set<string>();
  const style = all
    .filter((x) => !onTopic.includes(x))
    .sort((a, b) => (b.q.marks ?? 0) - (a.q.marks ?? 0))
    .filter((x) => !seen.has(x.q.type) && seen.add(x.q.type))
    .slice(0, 4);
  const user =
    `Topic: ${t.name}: ${summary}\n\n` +
    `Past questions on this topic:\n${onTopic.map(fmt).join("\n") || "(none: this topic has not been asked yet)"}\n\n` +
    `Other questions by this professor (style only):\n${style.map(fmt).join("\n")}\n\n` +
    `Course material excerpts:\n${excerpts}`;
  const system =
    `You write likely exam questions for the university course "${courseTitle}", in the style of this professor's past papers ` +
    "(their question types, mark sizes and phrasing). Use ONLY the course material excerpts for facts. Write exactly 2 NEW questions on the topic " +
    "(not copies of past ones): one short (0.5-3 marks, the professor's short-answer or MCQ style) and one longer (4-8 marks: scenario/design, numerical " +
    "or 'explain with a diagram', whichever this professor uses for similar topics). " +
    (anyKey ? "Write each model answer in the style of the answer key shown. " : "Write each model answer the way a marking scheme would: key points with the mark split. ") +
    "Cite the excerpts used as [n].";
  const res = await patient(`generate ${t.name}`, () => extractJson({ schema: Generated, schemaName: "predicted_questions", reasoningEffort: "low", temperature: 0.3, system, user, model: MODEL() }));
  const data = res.data.questions.slice(0, 2).map((g): PredictedQuestion => {
    const used = [...new Set([...g.citations, ...[...g.model_answer.matchAll(/\[(\d)\]/g)].map((m) => Number(m[1]))])].filter((n) => n >= 1 && n <= hits.length).sort();
    const citations = used.map((n) => ({ n, label: hits[n - 1]!.payload.cite, passage: hits[n - 1]!.payload.text.split(/\s+/).slice(0, 40).join(" ") + "…" }));
    const grounded = [...new Set(citations.map((c) => c.label))].join("; ") || "the course material";
    return {
      topic: t.name,
      text: g.text.trim(),
      type: g.type,
      marks: g.marks,
      modelAnswer: g.model_answer.trim(),
      answerLabel: anyKey ? `AI model answer in the style of the official key, grounded in ${grounded}` : `AI model answer, grounded in ${grounded} (no official key)`,
      citations,
      styledOn: g.styled_on?.trim() || null,
    };
  });
  return { data };
}

// ---------- main ----------

async function main() {
  const args = process.argv.slice(2);
  const arg = args.find((a) => !a.startsWith("--")) ?? "llm";
  const courseId = resolveCourseId(arg);
  const m = courseId ? MATERIAL[courseId] : undefined;
  if (!courseId || !m) throw new Error(`Unknown course "${arg}". Known: ${Object.values(MATERIAL).map((x) => `${x.courseId} (${x.dir})`).join(", ")}`);
  // Past papers live in data/courses/<dir>/past-papers/; the older data/past-papers/<dir>/ still works.
  const newDir = path.join("data", "courses", m.dir, "past-papers");
  const oldDir = path.join("data", "past-papers", m.dir);
  const hasPdf = async (d: string) => (await readdir(d).catch(() => [] as string[])).some((f) => /\.pdf$/i.test(f));
  const dir = (await hasPdf(newDir)) || !(await hasPdf(oldDir)) ? newDir : oldDir;
  if (!m.meta.topics.length) throw new Error(`${courseId} has no topic map yet: run npm run ingest -- ${m.dir} first.`);
  const cacheDir = path.join(dir, ".cache");
  const topics = m.meta.topics;
  const topicNames = topics.map((t) => t.name);
  console.log(`${courseId}: ${topics.length} topics in the map (built ${m.meta.builtAt ?? "?"}); model ${MODEL()}`);

  // 1. papers -> exams
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => /\.pdf$/i.test(f) && !/-key\.pdf$/i.test(f)).sort();
  if (!files.length) throw new Error(`No past papers in ${dir}`);
  const exams: RawExam[] = [];
  for (const f of files) {
    const keyFile = path.join(dir, f.replace(/\.pdf$/i, "-key.pdf"));
    const hasKeyFile = await access(keyFile).then(() => true, () => false);
    const pages = await pdfPagesRaw(new Uint8Array(await readFile(path.join(dir, f))));
    const split = splitExams(pages, f, hasKeyFile);
    if (hasKeyFile) {
      const keyText = (await pdfPagesRaw(new Uint8Array(await readFile(keyFile)))).join("\n\n");
      for (const e of split) e.text += `\n\n--- ANSWER KEY ---\n${keyText.slice(0, 6000)}`;
    }
    for (const e of split) {
      if (exams.some((x) => x.meta.id === e.meta.id)) e.meta.id += `-${exams.length}`;
      exams.push(e);
    }
  }
  exams.sort((a, b) => (a.meta.date ?? "").localeCompare(b.meta.date ?? ""));
  for (const e of exams) console.log(`  ${e.file}: ${e.meta.label} (${e.meta.semester ?? "semester ?"}), ${e.meta.totalMarks ?? "?"} marks, answer key: ${e.meta.hasKey ? "yes" : "no"}`);
  if (args.includes("--dry-run")) return;

  // 2. extraction (cached per exam text + topic list + model)
  await mkdir(cacheDir, { recursive: true });
  const exFile = path.join(cacheDir, "extracted.json");
  const exCache = await readJson<Record<string, { questions: ExtractedQuestion[]; model: string }>>(exFile, {});
  const all: { q: ExtractedQuestion; exam: ExamMeta }[] = [];
  for (const e of exams) {
    const key = sha([EXTRACT_VERSION, MODEL(), e.text, topicNames.join("|")].join("\n"));
    if (!exCache[key]) {
      const r = await patient(`extract ${e.meta.label}`, () => extractQuestions(e, topics, undefined, MODEL()));
      exCache[key] = { questions: r.questions, model: r.model };
      await writeFile(exFile, JSON.stringify(exCache, null, 2) + "\n");
    }
    const qs = exCache[key]!.questions.map((q) => ({ ...q, exam: e.meta.id }));
    const matched = qs.filter((q) => q.topic).length;
    console.log(`  ${e.meta.label}: ${qs.length} questions, ${matched} matched to a topic${exCache[key]!.model !== MODEL() ? ` (cached from ${exCache[key]!.model})` : ""}`);
    all.push(...qs.map((q) => ({ q, exam: e.meta })));
  }

  // 3 + 4. emphasis + scores
  const emphasis = await emphasisFor(m.collection, courseId, topicNames);
  const metas = exams.map((e) => e.meta);
  const refs = all.map((x) => toRef(x.q));
  const { topics: scored, notInLectures } = scoreTopics({ exams: metas, refs, emphasis, topicNames });

  // 5. predicted questions (cached)
  const genFile = path.join(cacheDir, "generated.json");
  const genCache = await readJson<Record<string, PredictedQuestion[]>>(genFile, {});
  const prevOut = path.join("src", "lib", "rag", "generated", `predictions-${m.dir}.json`);
  const questions: PredictedQuestion[] = [];
  if (!args.includes("--no-generate")) {
    const anyKey = metas.some((e) => e.hasKey);
    for (const t of scored.slice(0, GENERATE_TOP)) {
      const summary = topics.find((x) => x.name === t.name)?.summary ?? "";
      const cacheKey = sha([GEN_VERSION, MODEL(), t.name, summary, ...all.filter((x) => x.q.topic === t.name).map((x) => x.q.text)].join("\n"));
      if (!genCache[cacheKey] || args.includes("--regen")) {
        const { data } = await generateFor(t, summary, COURSE_TITLE[courseId] ?? m.title, m.collection, courseId, all, anyKey);
        genCache[cacheKey] = data;
        await writeFile(genFile, JSON.stringify(genCache, null, 2) + "\n");
        console.log(`  generated ${data.length} questions: ${t.name}`);
      }
      questions.push(...genCache[cacheKey]!);
    }
  } else {
    const prev = await readJson<Partial<PredictionFile>>(prevOut, {});
    questions.push(...(prev.questions ?? []));
  }

  // 6. committed output (no past-paper text)
  const out: PredictionFile = { builtAt: new Date().toISOString(), model: MODEL(), courseId, weights: WEIGHTS, exams: metas, refs, emphasis, topics: scored, notInLectures, questions };
  await writeFile(prevOut, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nwrote ${prevOut}`);
  console.log(`\n rank  score  freq  rec  emph  notes  topic`);
  scored.slice(0, 12).forEach((t, i) =>
    console.log(` ${String(i + 1).padStart(4)}  ${t.score.toFixed(2)}   ${t.signals.frequency.toFixed(2)}  ${t.signals.recency.toFixed(2)}  ${t.signals.emphasis.toFixed(2)}  ${t.signals.coverage.toFixed(2)}   ${t.name}\n        ${t.reason}`),
  );
  if (notInLectures.length) console.log(`\nAlso examined, not in your lectures: ${notInLectures.map((x) => `${x.area} (${x.papers}/${x.ofPapers})`).join(", ")}`);
  const unmatchedMarks = refs.filter((r) => !r.topic).reduce((a, r) => a + (r.marks ?? 0), 0);
  const allMarks = refs.reduce((a, r) => a + (r.marks ?? 0), 0);
  console.log(`Matched to a lecture topic: ${refs.filter((r) => r.topic).length}/${refs.length} questions, ${Math.round((1 - unmatchedMarks / (allMarks || 1)) * 100)}% of marks`);
}

await main();
