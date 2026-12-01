"use client";

// Exam question predictor on the course page: ranked topics with reasons, predicted questions with
// citations and model answers, weak-topic flags from the twin, "also examined, not in your lectures",
// and a past-paper upload (re-scored in the browser).

import { useState } from "react";
import { coursePrediction } from "@/lib/predict";
import { examShort, QTYPE_LABEL, WEIGHTS, type ExamMeta, type QuestionRef, type TopicScore } from "@/lib/predict/score";
import { postWithStatus } from "@/lib/statusStream";
import { update } from "@/lib/store";
import { topicLevel, type Twin } from "@/lib/twin";
import type { AppState, PastPaper } from "@/lib/types";
import { Card, Chip } from "./ui";

const SHOW = 8;

interface UploadResult {
  fileName: string;
  exams: { exam: ExamMeta; questions: PastPaper["questions"]; model: string; source: string }[];
}

export function PredictorPanel({ s, courseId, noTopics = false, dir }: { s: AppState; courseId: string; noTopics?: boolean; dir?: string }) {
  const p = coursePrediction(s, courseId);
  const twin = s.twin!;
  const [all, setAll] = useState(false);
  const [openQ, setOpenQ] = useState<string | null>(null);
  const [openT, setOpenT] = useState<string | null>(null);
  const [how, setHow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    setNote(null);
    setBusy("Uploading…");
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("courseId", courseId);
      const res = await postWithStatus<UploadResult>("/api/past-paper", { body: form }, setBusy);
      const known = new Set([...(p?.exams ?? []).map((e) => e.id)]);
      const fresh = res.exams.filter((x) => !known.has(x.exam.id));
      if (!fresh.length) {
        setNote(`${res.fileName}: ${res.exams.map((x) => x.exam.label).join(", ") || "no exam"} is already included.`);
        return;
      }
      const today = s.today;
      update((x) => ({
        ...x,
        pastPapers: [
          ...(x.pastPapers ?? []),
          ...fresh.map((f, i): PastPaper => ({ id: `${f.exam.id}-${Date.now()}-${i}`, courseId, exam: f.exam, questions: f.questions, fileName: res.fileName, addedOn: today })),
        ],
      }));
      const matched = fresh.reduce((a, f) => a + f.questions.filter((q) => q.topic).length, 0);
      const total = fresh.reduce((a, f) => a + f.questions.length, 0);
      const models = [...new Set(fresh.map((f) => f.model.replace(/^openai\//, "")))].join(", ");
      const backup = fresh.some((f) => f.source === "fallback") ? " (today's Gemini quota is used up: read by the backup model, check the questions)" : "";
      setNote(`Added ${fresh.map((f) => f.exam.label).join(", ")}: ${total} questions, ${matched} matched to your lecture topics (read by ${models}${backup}). Scores and your plan were updated.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(null);
    }
  }

  const uploadBox = (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="cursor-pointer rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-100">
        {busy ? busy : "Add a past paper (PDF)"}
        <input
          type="file"
          accept="application/pdf"
          className="hidden"
          disabled={!!busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
      </label>
      {note && <span className="text-zinc-600">{note}</span>}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  );

  if (noTopics) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="font-pixel text-xs">Predicted questions</h2>
        <p className="text-sm text-zinc-600">
          Predictions map past exam questions onto this subject&apos;s topic map, so they need its material first. Add material, run <code>npm run ingest -- {dir ?? courseId}</code>, then put past papers in <code>data/courses/{dir ?? courseId}/past-papers/</code> and run <code>npm run predict -- {dir ?? courseId}</code>.
        </p>
      </Card>
    );
  }

  if (!p) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="font-pixel text-xs">Predicted questions</h2>
        <p className="text-sm text-zinc-600">No past papers yet. Add one and Ahead will rank the topics most likely to come in your exam.</p>
        {uploadBox}
      </Card>
    );
  }

  const examById = new Map(p.exams.map((e) => [e.id, e]));
  const refChip = (r: QuestionRef) => {
    const e = examById.get(r.exam);
    return `${e ? examShort(e) : r.exam} ${r.q}${r.marks ? ` · ${r.marks}M` : ""}`;
  };
  const topics = all ? p.topics : p.topics.slice(0, SHOW);
  const qByTopic = new Map<string, typeof p.questions>();
  for (const q of p.questions) qByTopic.set(q.topic, [...(qByTopic.get(q.topic) ?? []), q]);
  const weakLikely = p.topics.slice(0, 5).filter((t) => isWeak(twin, courseId, t));

  return (
    <Card className="space-y-5 p-5">
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-pixel text-xs">Predicted questions</h2>
          {uploadBox}
        </div>
        <button type="button" onClick={() => setHow(!how)} aria-expanded={how} className="btn btn-sm">
          {how ? "▲" : "▼"} {p.exams.length} past paper{p.exams.length === 1 ? "" : "s"} · how it&apos;s scored
        </button>
        {how && (
        <p className="text-xs text-zinc-500">
          From {p.exams.length} past paper{p.exams.length === 1 ? "" : "s"} ({p.exams.map((e) => examShort(e)).join(", ")}) and your lectures, slides and notes. Score ={" "}
          {WEIGHTS.frequency * 100}% how often it was asked + {WEIGHTS.recency * 100}% how recently + {WEIGHTS.emphasis * 100}% how much it was taught +{" "}
          {WEIGHTS.coverage * 100}% your notes.{p.model ? ` Questions read and predicted by ${p.model.replace(/^openai\//, "")}.` : ""}
        </p>
        )}
        {weakLikely.length > 0 && (
          <p className="border-2 border-black bg-red-50 px-3 py-2 text-sm text-red-800">
            <span className="font-medium">Revise first:</span> {weakLikely.map((t) => t.name).join(", ")}: likely to come, and you&apos;re weak here. Your plan
            already puts {weakLikely.length === 1 ? "it" : "them"} early.
          </p>
        )}
      </div>

      <ol className="grid gap-2.5 sm:grid-cols-2">
        {topics.map((t, i) => {
          const qs = qByTopic.get(t.name) ?? [];
          const weak = isWeak(twin, courseId, t);
          const tOpen = openT === t.name;
          return (
            <li key={t.name} className={`border-[3px] border-black bg-white shadow-[3px_3px_0_#000] ${tOpen ? "sm:col-span-2" : ""}`}>
              <button type="button" onClick={() => setOpenT(tOpen ? null : t.name)} aria-expanded={tOpen} className="flex w-full items-center gap-2 p-2.5 text-left">
                <span className="font-pixel text-[10px] text-zinc-500">#{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold" title={t.name}>
                    {t.name}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    {weak && (
                      <Chip tone="red" title={topicLevel(twin, courseId, t.name).why}>
                        weak: revise first
                      </Chip>
                    )}
                    {qs.length > 0 && <Chip tone="cyan">{qs.length} predicted Q</Chip>}
                  </span>
                </span>
                <ScoreBar score={t.score} />
                <span className="text-[10px]">{tOpen ? "▲" : "▼"}</span>
              </button>
              {tOpen && (
              <div className="space-y-1.5 border-t-[3px] border-black p-2.5">
              <p className="text-xs text-zinc-600">{t.reason}</p>
              {t.refs.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {t.refs.slice(0, 6).map((r) => (
                    <span key={`${r.exam}-${r.q}`} className="border border-black bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-700" title={QTYPE_LABEL[r.type]}>
                      {refChip(r)}
                    </span>
                  ))}
                  {t.refs.length > 6 && <span className="text-[11px] text-zinc-400">+{t.refs.length - 6} more</span>}
                </div>
              )}
              {qs.length > 0 && (
                <div className="space-y-2 pt-1">
                  {qs.map((q, k) => {
                    const key = `${t.name}-${k}`;
                    const open = openQ === key;
                    return (
                      <div key={key} className="border-2 border-black bg-cyan-50 px-3 py-2 text-sm">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-indigo-800">
                          <span className="font-semibold uppercase tracking-wide">Predicted</span>
                          <span>
                            {QTYPE_LABEL[q.type]} · {q.marks}M
                          </span>
                          {q.styledOn && <span className="text-zinc-500">styled on {q.styledOn}</span>}
                        </div>
                        <p className="mt-1 whitespace-pre-line text-zinc-900">{q.text}</p>
                        <button onClick={() => setOpenQ(open ? null : key)} className="mt-1 text-xs text-indigo-700 hover:underline">
                          {open ? "Hide model answer ▾" : "Show model answer ▸"}
                        </button>
                        {open && (
                          <div className="mt-1 space-y-1 border-l-2 border-indigo-200 pl-2 text-xs text-zinc-700">
                            <p className="whitespace-pre-line">{q.modelAnswer}</p>
                            <p className="italic text-zinc-500">{q.answerLabel}</p>
                            {q.citations.map((c) => (
                              <p key={c.n} className="text-zinc-500">
                                <span className="font-semibold text-indigo-700">[{c.n}]</span> {c.label}: “{c.passage}”
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              </div>
              )}
            </li>
          );
        })}
      </ol>
      {p.topics.length > SHOW && (
        <button onClick={() => setAll(!all)} className="btn btn-sm">
          {all ? "Show top topics only" : `Show all ${p.topics.length} topics`}
        </button>
      )}

      {p.notInLectures.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-sm font-medium text-zinc-700">Also examined, not in your lectures</h3>
          <ul className="space-y-1 text-xs text-zinc-600">
            {p.notInLectures.slice(0, 10).map((x) => (
              <li key={x.area}>
                <span className="font-medium text-zinc-800">{x.area}</span>: {x.papers} of {x.ofPapers} papers, {x.marks} marks ({x.refs.slice(0, 3).map(refChip).join(", ")})
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-zinc-400">No predicted questions here: Ahead only writes questions it can ground in your course material.</p>
        </div>
      )}

      {p.uploaded.length > 0 && (
        <div className="text-[11px] text-zinc-500">
          Your uploads:{" "}
          {p.uploaded.map((u) => (
            <span key={u.id} className="mr-2">
              {u.exam.label} ({u.fileName}){" "}
              <button onClick={() => update((x) => ({ ...x, pastPapers: (x.pastPapers ?? []).filter((y) => y.id !== u.id) }))} className="text-red-600 hover:underline">
                remove
              </button>
            </span>
          ))}
        </div>
      )}
      <p className="text-[11px] text-zinc-400">Papers you upload are read by the AI to list their questions; the questions stay on this device.</p>
    </Card>
  );
}

function isWeak(twin: Twin, courseId: string, t: TopicScore): boolean {
  return topicLevel(twin, courseId, t.name).level === "beginner" && t.score >= 0.3;
}

function ScoreBar({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  return (
    <span className="inline-flex shrink-0 flex-col items-end gap-1" title={`Likelihood score ${pct}/100`}>
      <span className="font-pixel text-xs tabular-nums">{pct}</span>
      <span className="flex gap-[2px]">
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className="h-2 w-2.5 border border-black" style={{ backgroundColor: i < Math.round(pct / 20) ? "#f2b705" : "#e5dfd2" }} />
        ))}
      </span>
    </span>
  );
}
