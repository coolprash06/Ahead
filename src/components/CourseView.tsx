"use client";

// Course page: doubt chat over the lecture material (RAG), the topic map with
// the student's level per topic, and the Twin Curator's proposals.

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { PRIVACY_NOTE } from "@/lib/brand";
import { PredictorPanel } from "./PredictorPanel";
import type { ChatAnswer, Citation, Scope } from "@/lib/ai/chat";
import type { CuratorProposal } from "@/lib/ai/curator";
import { committedExamCount } from "@/lib/predict";
import { MATERIAL_FOLDERS, materialFor, materialStatus, notesCoverage, type CourseMaterial, type MaterialMeta, type MaterialStatus, type MaterialTopic } from "@/lib/rag/courses";
import { postWithStatus } from "@/lib/statusStream";
import { getState, update, useAppState } from "@/lib/store";
import {
  applyProposal,
  approachSummary,
  curatorContext,
  describeProposal,
  doubtSlice,
  logDoubt,
  proposalBlocked,
  recordCheck,
  rejectProposal,
  setPaperDetailed,
  STYLE_LABEL,
  subjectProfile,
  subjectStrength,
  topicLevel,
  UNMATCHED,
  weakTopics,
  type CheckVerdict,
  type ExplanationStyle,
  type Level,
  type Twin,
  type TwinProposal,
} from "@/lib/twin";
import type { AppState } from "@/lib/types";
import { Markdown } from "./Markdown";
import { STATUS_BADGE, STRENGTH_TONE, styleLine } from "./SubjectsView";
import { Badge, Card, CourseChip, Loading } from "./ui";

/** Starter questions per subject (others: built from the topic map). */
const SUGGEST: Record<string, string[]> = {
  llm: ["How is RAG different from just asking the LLM?", "What's the difference between term-based and embedding-based retrieval?", "What is HNSW?"],
};

interface Msg {
  role: "student" | "tutor";
  text: string;
  // tutor
  check?: string | null;
  citations?: Citation[];
  topic?: string | null;
  approach?: ExplanationStyle;
  level?: Level;
  prerequisite?: string | null;
  note?: string;
  /** Approach that didn't land, when this answer re-explains another way. */
  switchedFrom?: ExplanationStyle;
  /** lecture | related (general knowledge, not counted) | unrelated (declined). */
  scope?: Scope;
  // student
  verdict?: CheckVerdict | null;
}

const IDLE_MS = 10 * 60 * 1000;
const MIN_STUDENT_TURNS = 2;

const LEVEL_TONE: Record<Level, "red" | "amber" | "green"> = { beginner: "red", intermediate: "amber", advanced: "green" };
const VERDICT_LABEL: Record<CheckVerdict, { text: string; tone: "green" | "amber" | "red" }> = {
  understood: { text: "Got it ✓", tone: "green" },
  partly: { text: "Partly", tone: "amber" },
  not_yet: { text: "Not yet", tone: "red" },
};

export function CourseView({ courseId }: { courseId: string }) {
  const s = useAppState();
  const m = materialFor(courseId);
  if (!s) return <Loading />;
  const course = s.courses.find((c) => c.id === courseId);
  if (!course || !m) {
    return (
      <Card>
        <p className="text-sm text-zinc-600">Unknown subject. </p>
        <Link href="/subjects" className="text-sm text-indigo-600 underline">Back to Subjects</Link>
      </Card>
    );
  }
  // No topic map yet: show the course handout's topics (levels from grades / what the student said).
  const fromHandout = !m.meta.topics.length;
  const topics: MaterialTopic[] = fromHandout ? course.topics.map((t) => ({ id: t.id, name: t.name, summary: "", lectures: [], prerequisites: [], chunkCount: 0 })) : m.meta.topics;
  const status = materialStatus(m, committedExamCount(courseId));
  return <CourseInner key={courseId} s={s} courseId={courseId} courseTitle={course.title} chip={<CourseChip course={course} />} topics={topics} fromHandout={fromHandout} lectures={m.meta.lectures} meta={m.meta} material={m} status={status} />;
}

function CourseInner({
  s,
  courseId,
  courseTitle,
  chip,
  topics,
  fromHandout,
  lectures,
  meta,
  material,
  status,
}: {
  s: AppState;
  courseId: string;
  courseTitle: string;
  chip: React.ReactNode;
  topics: MaterialTopic[];
  fromHandout: boolean;
  lectures: { n: number; date: string | null; title: string; slides: boolean }[];
  meta: MaterialMeta;
  material: CourseMaterial;
  status: MaterialStatus;
}) {
  const twin = s.twin!;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [curating, setCurating] = useState<string | null>(null);
  const [curatorNote, setCuratorNote] = useState<string | null>(null);
  const [openCite, setOpenCite] = useState<string | null>(null);
  // Session state for adaptive explanations.
  const sess = useRef({ anchor: null as string | null, check: null as string | null, topic: null as string | null, approach: null as ExplanationStyle | null, tried: [] as ExplanationStyle[], scope: "lecture" as Scope });
  // Curator bookkeeping: run once per session (End session, leaving, or idle).
  const curatedAt = useRef(0);
  const msgsRef = useRef(msgs);
  useEffect(() => {
    msgsRef.current = msgs;
  }, [msgs]);
  const bottom = useRef<HTMLDivElement>(null);

  const topicNames = topics.map((t) => t.name);
  const pending = twin.pending.filter((p) => p.courseId === courseId);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs.length, busy]);

  const runCurator = useCallback(
    async (why: "button" | "leave" | "idle") => {
      const all = msgsRef.current;
      const studentTurns = all.filter((x) => x.role === "student").length;
      if (studentTurns < MIN_STUDENT_TURNS || all.length <= curatedAt.current) {
        if (why === "button") setCuratorNote(`Ask at least ${MIN_STUDENT_TURNS} questions or replies first, then end the session.`);
        return;
      }
      const sessionMsgs = all.slice(curatedAt.current);
      curatedAt.current = all.length;
      const discussed = [...new Set(sessionMsgs.map((x) => x.topic).filter((x): x is string => !!x))];
      const t0 = getState().twin ?? twin;
      const ctx = curatorContext(t0, courseId, discussed.length ? discussed : topicNames.slice(0, 4));
      if (why === "button") setCurating("Reviewing this session…");
      try {
        const res = await postWithStatus<{ proposals: CuratorProposal[]; dropped: number }>(
          "/api/curate",
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              courseId,
              courseTitle,
              turns: sessionMsgs.map((x) => ({ role: x.role, text: x.text.slice(0, 1500), topic: x.topic ?? null, approach: x.approach ?? null, level: x.level ?? null, check: x.check ?? null, verdict: x.verdict ?? null })),
              twin: ctx.twin,
              locked: ctx.locked,
              topics: topicNames,
            }),
          },
          (msg) => why === "button" && setCurating(msg),
        );
        let added = 0;
        update((st) => {
          if (!st.twin) return st;
          const fresh = res.proposals
            .map((p): TwinProposal => ({ ...p, courseId, id: crypto.randomUUID(), at: new Date().toISOString() }))
            .filter((p) => !proposalBlocked(st.twin!, p))
            .filter((p) => !st.twin!.pending.some((q) => q.field === p.field && q.topic === p.topic && q.value === p.value));
          added = fresh.length;
          return { ...st, twin: { ...st.twin, pending: [...st.twin.pending, ...fresh] } };
        });
        setCuratorNote(added ? null : "Session reviewed: nothing new to learn about you this time.");
      } catch (e) {
        curatedAt.current = 0; // allow a retry
        if (why === "button") setCuratorNote(e instanceof Error ? e.message : "Couldn't review the session.");
      } finally {
        setCurating(null);
      }
    },
    [courseId, courseTitle, topicNames, twin],
  );

  // Auto-run on leaving the page and after 10 idle minutes.
  const runRef = useRef(runCurator);
  useEffect(() => {
    runRef.current = runCurator;
  }, [runCurator]);
  useEffect(() => () => void runRef.current("leave"), []);
  useEffect(() => {
    if (!msgs.length) return;
    const id = setTimeout(() => void runRef.current("idle"), IDLE_MS);
    return () => clearTimeout(id);
  }, [msgs.length]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setInput("");
    const studentMsg: Msg = { role: "student", text: q };
    const history = [...msgs, studentMsg];
    setMsgs(history);
    setBusy("Searching the lectures…");
    const cur = sess.current;
    try {
      const st = getState();
      const res = await postWithStatus<ChatAnswer>(
        "/api/chat",
        {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            courseId,
            courseTitle,
            turns: history.slice(-6).map((x) => ({ role: x.role, text: (x.role === "tutor" && x.check ? `${x.text}\nCheck: ${x.check}` : x.text).slice(0, 3500) })),
            anchorQuestion: cur.anchor,
            pendingCheck: cur.check,
            tried: cur.tried.slice(-5),
            slice: doubtSlice(st, courseId, topicNames),
            detailedPapers: st.twin?.detailedPapers?.[courseId] ?? [],
          }),
        },
        setBusy,
      );

      // Unrelated to the course: declined in one line; nothing reaches the twin.
      if (res.scope === "unrelated") {
        sess.current = { anchor: null, check: null, topic: null, approach: null, tried: [], scope: "lecture" };
        setMsgs((prev) => [...prev, { role: "tutor", text: res.answer, scope: "unrelated" }]);
        return;
      }

      // Outcome of the previous explanation -> twin (usage).
      const verdict: CheckVerdict | null = res.verdict ?? (res.confused ? "not_yet" : null);
      const isNewQuestion = !verdict && !res.followUp;
      // A follow-up keeps the scope of the question it follows.
      const scope: Scope = isNewQuestion ? res.scope : cur.scope;
      // A new question that matches no topic stays unmatched (never inherits the previous topic).
      // General-knowledge answers never count toward a topic.
      const topic = scope !== "lecture" ? null : isNewQuestion ? res.topic : (res.topic ?? cur.topic);
      update((x) => {
        if (!x.twin) return x;
        let t = x.twin;
        if (verdict && cur.topic && cur.scope === "lecture") t = recordCheck(t, courseId, cur.topic, verdict, cur.approach);
        if (isNewQuestion) t = logDoubt(t, { courseId, topic: scope === "lecture" ? (res.topic ?? UNMATCHED) : UNMATCHED, question: q.slice(0, 300) });
        return { ...x, twin: t };
      });

      if (isNewQuestion) sess.current = { anchor: q, check: null, topic: null, approach: null, tried: [], scope };
      sess.current.check = res.checkQuestion;
      sess.current.topic = topic;
      sess.current.approach = res.approach;
      sess.current.tried = [...sess.current.tried, res.approach];

      const switchedFrom = verdict && verdict !== "understood" && cur.approach && cur.approach !== res.approach ? cur.approach : undefined;
      const note =
        res.source === "fallback"
          ? `Today's AI quota is used up: answered by the backup model (${res.model.replace(/^openai\//, "")}).`
          : res.source === "demo"
            ? `Today's AI quota is used up: showing a saved answer from ${res.model.replace(/^openai\//, "")}.`
            : res.source === "cache"
              ? "AI unavailable: showing the last saved answer to this exact question."
              : undefined;
      setMsgs((prev) => [
        ...prev.slice(0, -1),
        { ...studentMsg, verdict },
        { role: "tutor", text: res.answer, check: res.checkQuestion, citations: res.citations, topic, approach: res.approach, level: res.level, prerequisite: res.prerequisite, note, switchedFrom, scope },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  const lastMsg = msgs.at(-1);
  const awaitingCheck = lastMsg?.role === "tutor" && !!lastMsg.check;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        {chip}
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">{courseTitle}</h1>
        <Badge tone={STATUS_BADGE[status.level].tone}>{STATUS_BADGE[status.level].text}</Badge>
        <span className="text-xs text-zinc-500">
          {status.level === "empty"
            ? "nothing searchable yet"
            : meta.sources?.length
              ? `${meta.sources.filter((x) => x.kind !== "paper").length} sources searchable`
              : `${lectures.length} lecture${lectures.length === 1 ? "" : "s"} searchable`}
        </span>
      </div>
      {status.level === "partial" && (
        <p className="-mt-3 text-xs text-amber-800">
          {status.line} <span className="text-zinc-500">Not added yet: {status.missing.map((x) => x.split(" ")[0]).join(", ")}</span>
        </p>
      )}

      {pending.length > 0 && <Proposals pending={pending} twin={twin} />}

      <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
        {status.level === "empty" ? (
          <EmptyMaterial courseTitle={courseTitle} dir={material.dir} />
        ) : (
        <Card className="flex min-h-[60vh] flex-col p-0">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {msgs.length === 0 && (
              <div className="space-y-3 text-sm text-zinc-600">
                <p>Ask anything about {courseTitle}. Answers come only from this subject&apos;s material, with citations, pitched at your level for each topic and in the way that works for you in this subject, and end with one quick check question.</p>
                <p className="text-xs text-zinc-500">{status.line}</p>
                <div className="flex flex-wrap gap-2">
                  {(SUGGEST[courseId] ?? topics.slice(0, 3).map((t) => `What is ${t.name}?`)).map((x) => (
                    <button key={x} onClick={() => send(x)} className="rounded-full border border-zinc-300 px-3 py-1 text-xs hover:bg-zinc-100">
                      {x}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((msg, i) =>
              msg.role === "student" ? (
                <div key={i} className="flex flex-col items-end gap-1">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-zinc-900 px-4 py-2 text-sm text-white">{msg.text}</div>
                  {msg.verdict && (
                    <Badge tone={VERDICT_LABEL[msg.verdict].tone} title="How Ahead judged your answer to the check question">
                      {VERDICT_LABEL[msg.verdict].text}
                    </Badge>
                  )}
                </div>
              ) : msg.scope === "unrelated" ? (
                <div key={i} className="max-w-[92%] rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600">
                  <Markdown text={msg.text} />
                </div>
              ) : (
                <div key={i} className="max-w-[92%] space-y-2 text-sm text-zinc-800">
                  {msg.switchedFrom && (
                    <p className="text-xs font-medium text-indigo-700">
                      That didn&apos;t land, so trying another way: {msg.switchedFrom} → {msg.approach}
                    </p>
                  )}
                  {msg.scope === "related" && (
                    <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800" title="Not counted toward any topic level.">
                      Not from your lectures — general knowledge
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-zinc-500">
                    {msg.scope === "related" ? null : msg.topic ? (
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5">{msg.topic}</span>
                    ) : (
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5" title="No lecture topic clearly covers this question, so it is not counted against any topic.">unmatched topic</span>
                    )}
                    {msg.level && <span className="rounded bg-zinc-100 px-1.5 py-0.5">pitched at {msg.level}</span>}
                    {msg.approach && <span className="rounded bg-zinc-100 px-1.5 py-0.5">via {msg.approach}</span>}
                    {msg.prerequisite && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">refreshed prerequisite: {msg.prerequisite}</span>}
                  </div>
                  <Markdown text={msg.text} onCite={(n) => setOpenCite(`${i}-${n}`)} />
                  {msg.check && (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-indigo-900">
                      <span className="mr-1 text-xs font-semibold uppercase tracking-wide">Quick check</span> {msg.check}
                    </div>
                  )}
                  {!!msg.citations?.length && (
                    <div className="space-y-1">
                      {msg.citations.map((c) => {
                        const key = `${i}-${c.n}`;
                        const open = openCite === key;
                        return (
                          <div key={key} className="text-xs">
                            <button onClick={() => setOpenCite(open ? null : key)} className="text-left text-zinc-600 hover:text-zinc-900">
                              <span className="font-semibold text-indigo-700">[{c.n}]</span> {c.label}
                              {c.section ? ` · ${c.section}` : ""} {open ? "▾" : "▸"}
                            </button>
                            {open && <blockquote className="mt-1 border-l-2 border-indigo-200 pl-2 italic text-zinc-600">“{c.passage}”</blockquote>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {msg.note && <p className="text-xs text-amber-700">{msg.note}</p>}
                </div>
              ),
            )}
            {busy && <p className="animate-pulse text-sm text-zinc-500">{busy}</p>}
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div ref={bottom} />
          </div>

          <div className="space-y-2 border-t border-zinc-200 p-3">
            {awaitingCheck && !busy && (
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="self-center text-zinc-500">Answer the check question below, or:</span>
                <button onClick={() => send("I'm still confused, can you explain it another way?")} className="rounded-full border border-zinc-300 px-3 py-1 hover:bg-zinc-100">
                  Still confused
                </button>
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send(input);
              }}
              className="flex gap-2"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={awaitingCheck ? "Your answer to the check question…" : "Ask about the lectures…"}
                className="flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-500"
                maxLength={800}
              />
              <button disabled={!!busy || !input.trim()} className="rounded-lg bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-40">
                Send
              </button>
            </form>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
              <span>{curating ?? curatorNote ?? "When you're done, end the session so Ahead can learn how you learn."}</span>
              <button onClick={() => void runCurator("button")} disabled={!!curating || !!busy} className="rounded border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40">
                End session
              </button>
            </div>
          </div>
        </Card>
        )}

        <div className="space-y-4">
          <SubjectTwin twin={twin} courseId={courseId} courseTitle={courseTitle} material={material} />
          <TopicMap topics={topics} twin={twin} courseId={courseId} fromHandout={fromHandout} />
          {status.level !== "empty" && <MaterialPanel meta={meta} lectures={lectures} twin={twin} courseId={courseId} />}
          <p className="text-[11px] leading-snug text-zinc-500">{PRIVACY_NOTE}</p>
        </div>
      </div>

      <PredictorPanel s={s} courseId={courseId} noTopics={fromHandout} dir={material.dir} />
    </div>
  );
}

function MaterialPanel({ meta, lectures, twin, courseId }: { meta: MaterialMeta; lectures: { n: number; date: string | null; title: string }[]; twin: Twin; courseId: string }) {
  const src = meta.sources ?? [];
  const detailed = new Set(twin.detailedPapers?.[courseId] ?? []);
  const of = (k: string) => src.filter((x) => x.kind === k);
  const papers = of("paper");
  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-pixel text-xs">Course material</h2>
      {lectures.length > 0 && <div>
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">Lectures</h3>
        <ul className="space-y-0.5 text-xs text-zinc-600">
          {lectures.map((l) => (
            <li key={l.n}>
              Lecture {l.n}
              {l.title !== `Lecture ${l.n}` ? `: ${l.title}` : ""}
              {l.date ? ` · ${l.date}` : ""}
            </li>
          ))}
        </ul>
      </div>}
      {of("slides").length > 0 && (
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">Slides</h3>
          <ul className="space-y-0.5 text-xs text-zinc-600">
            {of("slides").map((x) => <li key={x.key}>{x.title}</li>)}
          </ul>
        </div>
      )}
      {of("tutorial").length > 0 && (
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">Tutorials</h3>
          <ul className="space-y-0.5 text-xs text-zinc-600">
            {of("tutorial").map((x) => <li key={x.key}>{x.title}</li>)}
          </ul>
        </div>
      )}
      {of("notes").length > 0 && (
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">Your notes</h3>
          <ul className="space-y-0.5 text-xs text-zinc-600">
            {of("notes").map((x) => (
              <li key={x.key}>
                {x.title}
                {x.figures ? <span className="text-zinc-400"> · {x.figures} figure{x.figures === 1 ? "" : "s"}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {papers.length > 0 && (
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">Papers</h3>
          <ul className="space-y-1.5 text-xs text-zinc-600">
            {papers.map((x) => {
              const slug = x.key.replace(/^P-/, "");
              const on = detailed.has(slug);
              return (
                <li key={x.key}>
                  <div className="text-zinc-800">{x.title}</div>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
                    <input type="checkbox" checked={on} onChange={(e) => update((s) => (s.twin ? { ...s, twin: setPaperDetailed(s.twin, courseId, slug, e.target.checked) } : s))} />
                    Discussed in detail in class
                  </label>
                  <div className="text-[11px] text-zinc-400">{on ? "Full paper is searched." : "Only the abstract is used, at low weight."}</div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}

function TopicMap({ topics, twin, courseId, fromHandout }: { topics: MaterialTopic[]; twin: Twin; courseId: string; fromHandout: boolean }) {
  const weak = weakTopics(twin, courseId);
  const byId = new Map(topics.map((t) => [t.id, t]));
  if (!topics.length) return null;
  return (
    <Card className="p-4">
      <h2 className="mb-2 font-pixel text-xs">Topic map · your level</h2>
      <ul className="space-y-1.5">
        {topics.map((t) => {
          const lv = topicLevel(twin, courseId, t.name);
          const weakPre = t.prerequisites.map((p) => byId.get(p)?.name).filter((n): n is string => !!n && weak.some((w) => w.toLowerCase() === n.toLowerCase()));
          return (
            <li key={t.id} className="border-2 border-black bg-white text-xs">
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-medium text-zinc-900" title={t.name}>
                    {t.name}
                  </span>
                  {weakPre.length > 0 && <span className="h-2.5 w-2.5 shrink-0 border border-black bg-redstone" title="Builds on a topic you're weak in" />}
                  <span title={lv.why}>
                    <Badge tone={LEVEL_TONE[lv.level]}>{lv.level}</Badge>
                  </span>
                </summary>
                <div className="space-y-1 border-t-2 border-black px-2 py-1.5 text-zinc-600">
                  {t.summary && <p>{t.summary}</p>}
                  <p>{lv.why}</p>
                  {t.prerequisites.length > 0 && (
                    <p>
                      builds on: {t.prerequisites.map((p) => byId.get(p)?.name ?? p).join(", ")}
                      {weakPre.length > 0 && <span className="font-semibold text-red-700"> (weak for you)</span>}
                    </p>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] text-zinc-500">
        {fromHandout
          ? "From the course handout: no material yet, so levels come from your grades and what you told Ahead. Hover a level to see why."
          : "Hover a level to see why. Topics and links were extracted from this subject's lectures, slides, tutorials, notes and paper abstracts."}
      </p>
    </Card>
  );
}

function Proposals({ pending, twin }: { pending: TwinProposal[]; twin: Twin }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-zinc-700">Ahead learned something about you</h2>
      <div className="grid gap-3 md:grid-cols-2">
        {pending.map((p) => {
          const blocked = proposalBlocked(twin, p);
          return (
            <Card key={p.id} className="space-y-2 border-indigo-200 p-4">
              <p className="text-sm font-medium text-zinc-900">{describeProposal(p)}</p>
              <blockquote className="border-l-2 border-indigo-200 pl-2 text-xs italic text-zinc-600">You said: “{p.evidence}”</blockquote>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-zinc-500">confidence {Math.round(p.confidence * 100)}% · from your last chat</span>
                <div className="flex gap-2">
                  <button
                    onClick={() => update((x) => (x.twin ? { ...x, twin: rejectProposal(x.twin, p.id) } : x))}
                    className="rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100"
                  >
                    Reject
                  </button>
                  <button
                    disabled={!!blocked}
                    title={blocked ?? "Add to your twin (source: inferred from chat)"}
                    onClick={() => update((x) => (x.twin ? { ...x, twin: applyProposal(x.twin, p) } : x))}
                    className="rounded bg-zinc-900 px-2 py-1 text-xs text-white disabled:opacity-40"
                  >
                    Accept
                  </button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

function EmptyMaterial({ courseTitle, dir }: { courseTitle: string; dir: string }) {
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">No material for {courseTitle} yet</h2>
        <p className="text-sm text-zinc-600">The doubt chat, topic map and predicted questions are built from this subject&apos;s own material. Fill any of these folders:</p>
      </div>
      <ul className="space-y-1 font-mono text-xs text-zinc-700">
        {MATERIAL_FOLDERS.map((f) => (
          <li key={f.folder}>
            data/courses/{dir}/{f.folder}/ <span className="font-sans text-zinc-500">· {f.label}</span>
          </li>
        ))}
      </ul>
      <div className="rounded-lg bg-zinc-50 p-3 font-mono text-xs text-zinc-700">
        npm run ingest -- {dir}
        <br />
        npm run predict -- {dir} <span className="font-sans text-zinc-500">(once past papers are in)</span>
      </div>
      <p className="text-xs text-zinc-500">
        Your plan and exam risk for this subject already work (<Link href="/" className="underline">Today</Link>, <Link href="/plan" className="underline">Plan</Link>): they come from the course handout and your grades, not from the material.
      </p>
    </Card>
  );
}

/** This subject's side of the twin (strength, style, what worked here, confusions, notes coverage). */
function SubjectTwin({ twin, courseId, courseTitle, material }: { twin: Twin; courseId: string; courseTitle: string; material: CourseMaterial }) {
  const st = subjectStrength(twin, courseId);
  const pr = subjectProfile(twin, courseId);
  const a = approachSummary(twin, courseId);
  const own = (x: ExplanationStyle) => (a.fromSubject.includes(x) ? "" : " (default)");
  const notes = notesCoverage(material, "Your");
  return (
    <Card className="space-y-2 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-pixel text-xs">Your twin in this subject</h2>
        <span title={st.why}>
          <Badge tone={STRENGTH_TONE[st.level]}>{st.level}</Badge>
        </span>
      </div>
      <ul className="space-y-1 text-xs text-zinc-600">
        <li>{styleLine(twin, courseId)}</li>
        {(a.worked.length > 0 || a.failed.length > 0) && (
          <li>
            {a.worked.length > 0 && <span className="text-emerald-700">works: {a.worked.map((x) => STYLE_LABEL[x] + own(x)).join(", ")}</span>}
            {a.worked.length > 0 && a.failed.length > 0 && " · "}
            {a.failed.length > 0 && <span className="text-red-700">avoid: {a.failed.map((x) => STYLE_LABEL[x] + own(x)).join(", ")}</span>}
          </li>
        )}
        {pr.recurringConfusions.length > 0 && <li>Keeps coming back to: {pr.recurringConfusions.join(", ")}</li>}
        <li>{notes.line}</li>
      </ul>
      <p className="text-[11px] text-zinc-400">
        The chat explains {courseTitle} this way. Only chats about this subject change it. <Link href="/twin" className="underline">Edit on Your Twin</Link>
      </p>
    </Card>
  );
}
