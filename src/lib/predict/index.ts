// Exam predictor, client side: the committed predictions (npm run predict) plus any past papers the
// student uploaded in the app, re-scored in the browser with the same transparent formula.

import llmPred from "../rag/generated/predictions-intro-to-llms.json";
import osPred from "../rag/generated/predictions-os.json";
import poplPred from "../rag/generated/predictions-popl.json";
import tocPred from "../rag/generated/predictions-toc.json";
import { materialFor } from "../rag/courses";
import type { AppState, PastPaper } from "../types";
import { scoreTopics, type ExamMeta, type NotInLectures, type PredictedQuestion, type PredictionFile, type QuestionRef, type TopicScore } from "./score";

const PREDICTIONS: Record<string, PredictionFile> = {
  llm: llmPred as unknown as PredictionFile,
  os: osPred as unknown as PredictionFile,
  ppl: poplPred as unknown as PredictionFile,
  toc: tocPred as unknown as PredictionFile,
};

/** Past exams the committed predictions were built from (0 = predictor not run for this subject). */
export function committedExamCount(courseId: string): number {
  return PREDICTIONS[courseId]?.exams.length ?? 0;
}

export interface CoursePrediction {
  builtAt: string | null;
  /** Model that extracted the past papers and wrote the predicted questions (shown in the panel). */
  model: string | null;
  exams: ExamMeta[];
  topics: TopicScore[];
  notInLectures: NotInLectures[];
  questions: PredictedQuestion[];
  uploaded: PastPaper[];
}

let memo: { key: unknown; courseId: string; value: CoursePrediction | null } | null = null;

/** Ranked topics for a course, or null when the course has no predictor data. */
export function coursePrediction(s: Pick<AppState, "pastPapers">, courseId: string): CoursePrediction | null {
  if (memo && memo.key === s.pastPapers && memo.courseId === courseId) return memo.value;
  const p = PREDICTIONS[courseId];
  const m = materialFor(courseId);
  let value: CoursePrediction | null = null;
  if (p && m && (p.exams.length || (s.pastPapers ?? []).some((x) => x.courseId === courseId))) {
    const uploaded = (s.pastPapers ?? []).filter((x) => x.courseId === courseId);
    const committedIds = new Set(p.exams.map((e) => e.id));
    const extra = uploaded.filter((u) => !committedIds.has(u.exam.id));
    const exams = [...p.exams, ...extra.map((u) => u.exam)];
    const refs: QuestionRef[] = [...p.refs, ...extra.flatMap((u) => u.questions.map(({ exam, q, marks, type, topic, area }) => ({ exam, q, marks, type, topic, area })))];
    const topicNames = m.meta.topics.map((t) => t.name);
    // Without uploads, the committed scores are exactly what the pipeline printed.
    const scored = extra.length ? scoreTopics({ exams, refs, emphasis: p.emphasis, topicNames }) : { topics: p.topics, notInLectures: p.notInLectures };
    value = { builtAt: p.builtAt, model: p.model || null, exams, topics: scored.topics, notInLectures: scored.notInLectures, questions: p.questions, uploaded };
  }
  memo = { key: s.pastPapers, courseId, value };
  return value;
}

/**
 * Revision weight multiplier from the predictor: 0.6x (unlikely) .. 1.4x (most likely), so likely topics get
 * more time and come first in the plan. 1 when the course has no prediction.
 */
export const PRED_MIN = 0.6;
export const PRED_MAX = 1.4;
export function predictionFactor(s: Pick<AppState, "pastPapers">, courseId: string, topicName: string): { factor: number; topic: TopicScore | null } {
  const p = coursePrediction(s, courseId);
  const t = p?.topics.find((x) => x.name.toLowerCase() === topicName.toLowerCase()) ?? null;
  if (!p || !t) return { factor: 1, topic: null };
  const top = p.topics[0]?.score || 1;
  return { factor: Math.round((PRED_MIN + (PRED_MAX - PRED_MIN) * Math.min(1, t.score / top)) * 100) / 100, topic: t };
}
