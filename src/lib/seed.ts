// Seeded demo student: a 3rd-year BITS CS student taking OS, PPL, TOC and
// Intro to LLMs (the RAG demo course), a few weeks into a post-midsem slump.
// Comes with a pre-built AI Twin (twin.ts demoTwin); its behaviour fields are
// then learned from the scripted history below.
//
// PLACEHOLDER DATA: the evaluation schemes below are realistic but NOT copied
// from real handouts (noted in the README). Every date is laid out relative
// to "today" so the demo always looks current.
//
// The story the data tells:
//  - Midsems ~3 weeks ago; little work done since (low recent pace).
//  - OS Assignment 2 due in 6 days, its core work pushed back 2-3 times  -> high risk.
//  - PPL Assignment 2 due in 9 days, one core chunk took 1.5x and the next
//    was pushed                                                          -> slipping.
//  - Days +16..+19: OS quiz, PPL quiz, TOC assignment and TOC quiz        -> crunch week.
//  - Past tasks consistently took ~1.4x their estimates               -> personal factor.

import { addDays, type ISODate } from "./dates";
import { breakdown, estimateHours } from "./breakdown";
import { replan } from "./planner";
import { gauss, makeRng, round1 } from "./rng";
import { demoTwin, refreshTwin } from "./twin";
import type { AppState, Assessment, AssessmentKind, Course, PlanStep, Task } from "./types";
// AI-generated step breakdowns, cached so the demo never needs a live LLM call.
// Regenerate with: npx tsx --env-file=.env.local eval/gen-seed-steps.mts
import seedSteps from "./seed-steps.json";
import { MATERIAL } from "./rag/courses";

/**
 * Intro to LLMs topics in teaching order, from the ingested topic map. The
 * "lectures" weight is lecture-equivalents of material (chunks / average
 * chunks per lecture), so revision time follows how long each topic was taught.
 */
function llmTopics(): Course["topics"] {
  const m = MATERIAL.llm!.meta;
  // A "lecture" = one taught session: a transcript or a slide deck. Notes and figures add chunks to the
  // topics they cover but are not extra sessions, so they are spread over the sessions here.
  const src = m.sources?.filter((s) => s.kind !== "paper");
  const sessions = src ? src.filter((s) => s.kind === "transcript" || s.kind === "slides").length : m.lectures.length;
  const material = src ? m.topics.reduce((a, t) => a + t.chunkCount, 0) : m.lectures.reduce((a, l) => a + l.chunks, 0);
  const perLecture = material / Math.max(1, sessions) || 1;
  return m.topics.map((t) => ({ id: `llm-${t.id}`, name: t.name, lectures: Math.max(0.1, Math.round((t.chunkCount / perLecture) * 10) / 10) }));
}

const COURSES: Course[] = [
  {
    id: "os",
    short: "OS",
    code: "CS F372",
    title: "Operating Systems",
    color: "#3b82f6",
    source: "seed",
    topics: [
      { id: "os-proc", name: "Processes and threads", lectures: 4 },
      { id: "os-sched", name: "CPU scheduling", lectures: 4 },
      { id: "os-sync", name: "Synchronization", lectures: 5 },
      { id: "os-dead", name: "Deadlocks", lectures: 3 },
      { id: "os-mem", name: "Memory management", lectures: 4 },
      { id: "os-vm", name: "Virtual memory and paging", lectures: 5 },
      { id: "os-fs", name: "File systems", lectures: 4 },
      { id: "os-io", name: "I/O and disk scheduling", lectures: 3 },
      { id: "os-sec", name: "Protection and security", lectures: 2 },
    ],
  },
  {
    id: "ppl",
    short: "PPL",
    code: "CS F301",
    title: "Principles of Programming Languages",
    color: "#f59e0b",
    source: "seed",
    topics: [
      { id: "ppl-syn", name: "Syntax, BNF and parsing", lectures: 3 },
      { id: "ppl-bind", name: "Names, binding and scope", lectures: 4 },
      { id: "ppl-fp", name: "Functional programming in Racket", lectures: 5 },
      { id: "ppl-lam", name: "Lambda calculus", lectures: 4 },
      { id: "ppl-types", name: "Type systems and type inference", lectures: 5 },
      { id: "ppl-ctrl", name: "Control flow and continuations", lectures: 3 },
      { id: "ppl-logic", name: "Logic programming in Prolog", lectures: 4 },
      { id: "ppl-oo", name: "Objects, classes and dispatch", lectures: 3 },
      { id: "ppl-gc", name: "Memory management and GC", lectures: 2 },
    ],
  },
  {
    id: "toc",
    short: "TOC",
    code: "CS F351",
    title: "Theory of Computation",
    color: "#10b981",
    source: "seed",
    topics: [
      { id: "toc-fa", name: "DFA and NFA", lectures: 4 },
      { id: "toc-re", name: "Regular expressions and the pumping lemma", lectures: 4 },
      { id: "toc-cfg", name: "Context-free grammars", lectures: 4 },
      { id: "toc-pda", name: "Pushdown automata", lectures: 3 },
      { id: "toc-cfl", name: "CFL pumping lemma and closure", lectures: 3 },
      { id: "toc-tm", name: "Turing machines", lectures: 4 },
      { id: "toc-dec", name: "Decidability", lectures: 3 },
      { id: "toc-red", name: "Reductions and undecidability", lectures: 4 },
      { id: "toc-cx", name: "Complexity: P, NP and NP-completeness", lectures: 3 },
    ],
  },
  {
    // PLACEHOLDER code and scheme. Topics are the real ones, read from the
    // ingest's topic map, so the seed always matches what the doubt chat uses.
    id: "llm",
    short: "LLM",
    code: "LLM 101",
    title: "Introduction to Large Language Models",
    color: "#8b5cf6",
    source: "seed",
    topics: llmTopics(),
  },
];

/** [courseId, slug, name, kind, weightage, day offset from today, topic index range] */
type Row = [string, string, string, AssessmentKind, number, number, [number, number]?];

// Each course sums to 100%.
const SCHEDULE: Row[] = [
  ["os", "q1", "Quiz 1", "quiz", 5, -42, [0, 2]],
  ["os", "a1", "Assignment 1: Unix shell", "assignment", 8, -35],
  ["os", "mid", "Midsem", "midsem", 30, -21, [0, 4]],
  ["os", "lab", "Lab evaluation", "lab", 5, -8, [0, 3]],
  ["os", "a2", "Assignment 2: CPU scheduler simulator", "assignment", 10, 6],
  ["os", "q2", "Quiz 2", "quiz", 7, 16, [5, 7]],
  ["os", "comp", "Comprehensive exam", "compre", 35, 33, [0, 8]],

  ["ppl", "a1", "Assignment 1: Racket warm-up", "assignment", 6, -38],
  ["ppl", "q1", "Quiz 1", "quiz", 7, -30, [0, 2]],
  ["ppl", "mid", "Midsem", "midsem", 30, -20, [0, 4]],
  ["ppl", "a2", "Assignment 2: Interpreter for MiniLang", "assignment", 12, 9],
  ["ppl", "q2", "Quiz 2", "quiz", 5, 17, [4, 6]],
  ["ppl", "comp", "Comprehensive exam", "compre", 40, 35, [0, 8]],

  ["toc", "t1", "Tutorial test 1", "tutorial", 5, -33, [0, 1]],
  ["toc", "mid", "Midsem", "midsem", 30, -19, [0, 4]],
  ["toc", "t2", "Tutorial test 2", "tutorial", 5, -4, [3, 4]],
  ["toc", "a1", "Assignment: Automata and grammars problem set", "assignment", 10, 18],
  ["toc", "q1", "Quiz", "quiz", 10, 19, [5, 7]],
  ["toc", "comp", "Comprehensive exam", "compre", 40, 37, [0, 8]],

  // Topic ranges follow the topic map's order: 0-7 lecture 1 (embeddings .. governance),
  // 8-11 lecture 2 (agents), 12-14 lecture 3 (fine-tuning, memory, quantization).
  ["llm", "q1", "Quiz 1", "quiz", 10, -25, [0, 2]],
  ["llm", "mid", "Midsem", "midsem", 25, -18, [0, 7]],
  ["llm", "a1", "Assignment: Build a mini RAG pipeline", "assignment", 15, 24],
  ["llm", "q2", "Quiz 2", "quiz", 10, 27, [8, 14]],
  ["llm", "comp", "Comprehensive exam", "compre", 40, 34, [0, 14]],
];

/** One-line briefs for the build-and-submit assessments (input to the AI step breakdown). */
export const BRIEFS: Record<string, string> = {
  "os-a1": "Write a mini Unix shell in C that runs commands, supports pipes, I/O redirection and background jobs, and handles Ctrl-C.",
  "os-a2": "Simulate FCFS, SJF, SRTF, Round Robin and priority CPU scheduling on a given process trace; output Gantt charts and compare average waiting and turnaround times.",
  "ppl-a1": "Racket exercises on recursion, higher-order functions (map, filter, fold) and list processing.",
  "ppl-a2": "Write an interpreter in Racket for MiniLang: arithmetic, let-bindings, first-class functions with lexical scope, conditionals and recursion; include a test suite.",
  "llm-a1": "Chunk a set of lecture notes, embed them, store them in a vector database, and answer questions with an LLM using retrieved context with citations; report retrieval accuracy on 20 test questions.",
  "toc-a1": "Problem set: construct DFAs/NFAs, convert a regex to an NFA, design CFGs and a PDA, and prove a language non-regular with the pumping lemma.",
};

export const SEED_COURSES = COURSES;
export const SEED_SCHEDULE = SCHEDULE;

/** Effort estimates that differ from the default formula. */
const EST_OVERRIDE: Record<string, number> = { "toc-t2": 6, "os-lab": 4.5 };

/** This student's tasks take ~1.4x their estimate (what the personal factor should learn). */
const TRUE_FACTOR = 1.4;

export function buildSeed(today: ISODate): AppState {
  const rng = makeRng(20261201);
  const courseById = new Map(COURSES.map((c) => [c.id, c]));

  const assessments: Assessment[] = SCHEDULE.map(([cid, slug, name, kind, weightage, offset, range]) => {
    const course = courseById.get(cid)!;
    const topicIds = range ? course.topics.slice(range[0], range[1] + 1).map((t) => t.id) : [];
    return {
      id: `${cid}-${slug}`,
      courseId: cid,
      name,
      kind,
      weightage,
      date: addDays(today, offset),
      dateStatus: "fixed",
      estHours: EST_OVERRIDE[`${cid}-${slug}`] ?? estimateHours(kind, weightage),
      topicIds,
      sourceQuote: `${name} | ${weightage}% | ${addDays(today, offset)}`,
      brief: BRIEFS[`${cid}-${slug}`],
      steps: (seedSteps as Record<string, PlanStep[]>)[`${cid}-${slug}`],
    };
  });

  const tasks: Task[] = [];
  const actual = (est: number) => round1(est * Math.min(2, Math.max(1, TRUE_FACTOR + 0.15 * gauss(rng))));

  for (const a of assessments) {
    const course = courseById.get(a.courseId)!;
    const parts = breakdown(a, course).map((t, i) => ({ ...t, id: `${a.id}-t${i}` }));
    const isPast = a.date < today;

    if (isPast) {
      // Completed work, ending the day before the due date. Revision: one task
      // per day. Submissions: crammed two a day into the final days (this
      // student's eve-of-deadline habit, which the twin then learns).
      // A few were pushed once before being done.
      const cram = ["assignment", "project", "lab"].includes(a.kind);
      parts.forEach((t, i) => {
        const day = addDays(a.date, cram ? -Math.ceil((parts.length - i) / 2) : -(parts.length - i));
        const pushed = rng() < 0.2 ? 1 : 0;
        tasks.push({
          ...t,
          plannedDate: day,
          firstPlannedDate: addDays(day, -pushed),
          deferCount: pushed,
          status: "done",
          doneDate: day,
          actualHours: actual(t.estHours),
        });
      });
      continue;
    }

    // In-flight work with a slipping history.
    const scripted = IN_FLIGHT[a.id];
    parts.forEach((t, i) => {
      const s = scripted?.[i];
      if (!s) {
        tasks.push(t); // not started: the planner will place it
        return;
      }
      const first = addDays(today, s.firstOffset);
      if (s.done) {
        tasks.push({
          ...t,
          plannedDate: first,
          firstPlannedDate: first,
          status: "done",
          doneDate: first,
          actualHours: round1(t.estHours * s.done),
        });
      } else {
        // Still todo, last scheduled for yesterday: overdue, pushed `defers` times already.
        tasks.push({ ...t, plannedDate: addDays(today, -1), firstPlannedDate: first, deferCount: s.defers ?? 0 });
      }
    });
  }

  // replan() counts yesterday's unfinished tasks as missed (+1 deferral) and
  // lays out the rest of the semester. The twin learns its behaviour from the
  // history first, so the plan is tuned to it (tune.ts), then once more after.
  return refreshTwin(replan(refreshTwin({
    version: 1,
    isDemo: true,
    createdOn: today,
    today,
    profile: { name: "Demo student", program: "B.E. Computer Science", year: 3 },
    courses: COURSES,
    assessments,
    tasks,
    pastPapers: [],
    settings: {
      // Sun … Sat: lighter weekdays (classes and labs), a long Saturday.
      capacity: [6, 4, 4, 3.5, 4, 3, 7],
      unavailable: [],
    },
    twin: demoTwin(today),
  })));
}

/**
 * Scripted history for in-flight assessments, by task index.
 * firstOffset: day first scheduled (relative to today).
 * done: completed on that day, taking `done` x its estimate.
 * defers: still todo, pushed this many times before yesterday; replan() adds
 *         one more for yesterday, so the UI shows defers + 1.
 */
const IN_FLIGHT: Record<string, { firstOffset: number; done?: number; defers?: number }[]> = {
  "os-a2": [
    { firstOffset: -7, done: 1.5 },
    { firstOffset: -5, defers: 2 },
    { firstOffset: -4, defers: 1 },
  ],
  "ppl-a2": [
    { firstOffset: -6, done: 1.3 },
    { firstOffset: -3, done: 1.5 },
    { firstOffset: -2, defers: 0 },
  ],
};
