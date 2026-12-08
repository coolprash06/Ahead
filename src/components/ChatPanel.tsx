"use client";

// Centre of the home screen: doubt chat over the course material (RAG), which
// can be limited to one file, and the Twin Curator's proposals.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatAnswer, Citation, Scope } from "@/lib/ai/chat";
import { COURSE } from "@/lib/course";
import { materialLine, sourceLabel, TOPIC_NAMES, type MaterialSource } from "@/lib/rag/courses";
import { postWithStatus } from "@/lib/statusStream";
import { getState, updateTwin } from "@/lib/store";
import {
  applyProposal,
  curatorContext,
  describeProposal,
  doubtSlice,
  logDoubt,
  proposalBlocked,
  recordCheck,
  rejectProposal,
  UNMATCHED,
  type CheckVerdict,
  type ExplanationStyle,
  type Level,
  type ProposalDraft,
  type Twin,
  type TwinProposal,
} from "@/lib/twin";
import { Markdown } from "./Markdown";
import { Badge, Card, Chip } from "./ui";

/** Starter questions. */
const SUGGEST = ["How is RAG different from just asking the LLM?", "What's the difference between term-based and embedding-based retrieval?", "What is HNSW?"];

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
  /** Source key of the one file this was asked about (null = all material). */
  file?: string | null;
  // student
  verdict?: CheckVerdict | null;
}

const IDLE_MS = 10 * 60 * 1000;
const MIN_STUDENT_TURNS = 2;

const VERDICT_LABEL: Record<CheckVerdict, { text: string; tone: "green" | "amber" | "red" }> = {
  understood: { text: "Got it ✓", tone: "green" },
  partly: { text: "Partly", tone: "amber" },
  not_yet: { text: "Not yet", tone: "red" },
};

/** Doubt chat over the course material, and the Twin Curator's proposals after a session. */
export function ChatPanel({
  twin,
  sources,
  file,
  onClearFile,
  onOpenCitation,
  inputRef,
}: {
  twin: Twin;
  sources: MaterialSource[];
  /** Source key the chat is limited to, or null for all material. */
  file: string | null;
  onClearFile: () => void;
  onOpenCitation: (c: Citation) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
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
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Scroll the chat box only, never the page.
    const el = scroller.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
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
      const ctx = curatorContext(getState().twin, discussed.length ? discussed : TOPIC_NAMES.slice(0, 4));
      if (why === "button") setCurating("Reviewing this session…");
      try {
        const res = await postWithStatus<{ proposals: ProposalDraft[]; dropped: number }>(
          "/api/curate",
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              turns: sessionMsgs.map((x) => ({ role: x.role, text: x.text.slice(0, 1500), topic: x.topic ?? null, approach: x.approach ?? null, level: x.level ?? null, check: x.check ?? null, verdict: x.verdict ?? null })),
              twin: ctx.twin,
              locked: ctx.locked,
              rules: getState().twin.instructions.rules.map(({ id, tag, text }) => ({ id, tag, text })),
            }),
          },
          (msg) => why === "button" && setCurating(msg),
        );
        let added = 0;
        updateTwin((t) => {
          const fresh = res.proposals
            .map((p): TwinProposal => ({ ...p, id: crypto.randomUUID(), at: new Date().toISOString() }))
            .filter((p) => !proposalBlocked(t, p))
            .filter((p) => !t.pending.some((q) => q.field === p.field && q.topic === p.topic && q.value === p.value));
          added = fresh.length;
          return { ...t, pending: [...t.pending, ...fresh] };
        });
        setCuratorNote(added ? null : "Session reviewed: nothing new to learn about you this time.");
      } catch (e) {
        curatedAt.current = 0; // allow a retry
        if (why === "button") setCuratorNote(e instanceof Error ? e.message : "Couldn't review the session.");
      } finally {
        setCurating(null);
      }
    },
    [],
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
    const studentMsg: Msg = { role: "student", text: q, file };
    const history = [...msgs, studentMsg];
    setMsgs(history);
    setBusy("Searching the lectures…");
    const cur = sess.current;
    // Switching files starts a new question: don't grade it as a reply to the last check question.
    const last = msgs.findLast((x) => x.role === "tutor");
    if (last && (last.file ?? null) !== file) cur.check = null;
    try {
      const current = getState().twin;
      const res = await postWithStatus<ChatAnswer>(
        "/api/chat",
        {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            turns: history.slice(-6).map((x) => ({ role: x.role, text: (x.role === "tutor" && x.check ? `${x.text}\nCheck: ${x.check}` : x.text).slice(0, 3500) })),
            anchorQuestion: cur.anchor,
            pendingCheck: cur.check,
            tried: cur.tried.slice(-5),
            slice: doubtSlice(current),
            detailedPapers: current.detailedPapers,
            source: file,
          }),
        },
        setBusy,
      );

      // Unrelated to the course: declined in one line; nothing reaches the twin.
      if (res.scope === "unrelated") {
        sess.current = { anchor: null, check: null, topic: null, approach: null, tried: [], scope: "lecture" };
        setMsgs((prev) => [...prev, { role: "tutor", text: res.answer, scope: "unrelated", file }]);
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
      updateTwin((twin0) => {
        let t = twin0;
        if (verdict && cur.topic && cur.scope === "lecture") t = recordCheck(t, cur.topic, verdict, cur.approach);
        if (isNewQuestion) t = logDoubt(t, { topic: scope === "lecture" ? (res.topic ?? UNMATCHED) : UNMATCHED, question: q.slice(0, 300) });
        return t;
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
          : res.source === "cache"
            ? "AI unavailable: showing the last saved answer to this exact question."
            : undefined;
      setMsgs((prev) => [
        ...prev.slice(0, -1),
        { ...studentMsg, verdict },
        { role: "tutor", text: res.answer, check: res.checkQuestion, citations: res.citations, topic, approach: res.approach, level: res.level, prerequisite: res.prerequisite, note, switchedFrom, scope, file },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  const lastMsg = msgs.at(-1);
  const awaitingCheck = lastMsg?.role === "tutor" && !!lastMsg.check && (lastMsg.file ?? null) === file;
  const scoped = sources.find((s) => s.key === file);
  const fileLabel = (key: string) => {
    const s = sources.find((x) => x.key === key);
    return s ? sourceLabel(s) : "a deleted file";
  };

  return (
    <div className="flex min-h-0 flex-col gap-4 lg:h-full">
      {twin.pending.length > 0 && <Proposals pending={twin.pending} twin={twin} />}

      <Card className="flex h-[75dvh] min-h-0 flex-col p-0! lg:h-auto lg:flex-1">
        <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {msgs.length === 0 && (
            <div className="space-y-3 text-sm text-zinc-600">
              <p>Ask anything about {COURSE.title}. Answers come from the course material, with citations, pitched at your level for each topic and in the way that works for you, and end with one quick check question.</p>
              <p className="text-xs text-zinc-500">{materialLine(sources)}</p>
              <div className="flex flex-wrap gap-2">
                {SUGGEST.map((x) => (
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
                {msg.file && <span className="text-[11px] text-zinc-500">about {fileLabel(msg.file)}</span>}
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
                    {msg.file ? "Not from this file — general knowledge" : "Not from your lectures — general knowledge"}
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
                <Markdown
                  text={msg.text}
                  onCite={(n) => {
                    const c = msg.citations?.find((x) => x.n === n);
                    if (c) onOpenCitation(c);
                  }}
                />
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
                          <button type="button" onClick={() => onOpenCitation(c)} title="Open this resource" className="text-left text-zinc-600 underline decoration-dotted underline-offset-2 hover:text-zinc-900">
                            <span className="font-semibold text-indigo-700">[{c.n}]</span> {c.label}
                            {c.section ? ` · ${c.section}` : ""}
                          </button>{" "}
                          <button type="button" onClick={() => setOpenCite(open ? null : key)} aria-expanded={open} className="whitespace-nowrap font-semibold text-zinc-500 hover:text-zinc-900">
                            quote {open ? "▾" : "▸"}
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
          {scoped && (
            <Chip tone="cyan" title={`Answers come only from ${sourceLabel(scoped)}`}>
              <span className="truncate">Only: {sourceLabel(scoped)}</span>
              <button type="button" onClick={onClearFile} aria-label="Remove: search all course material" title="Search all course material" className="shrink-0 px-1 font-bold hover:text-redstone">
                ✕
              </button>
            </Chip>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
            className="flex gap-2"
          >
            <input
              ref={inputRef}
              aria-label="Your question"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={awaitingCheck ? "Your answer to the check question…" : scoped ? "Ask about this file…" : "Ask about the course…"}
              className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-500"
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
    </div>
  );
}

function Proposals({ pending, twin }: { pending: TwinProposal[]; twin: Twin }) {
  return (
    <section className="panel shrink-0 space-y-2 p-3 lg:max-h-[38%] lg:overflow-y-auto">
      <h2 className="font-pixel text-xs">Ahead learned something about you</h2>
      <div className="grid gap-3 xl:grid-cols-2">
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
                    onClick={() => updateTwin((t) => rejectProposal(t, p.id))}
                    className="rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100"
                  >
                    Reject
                  </button>
                  <button
                    disabled={!!blocked}
                    title={blocked ?? "Add to your twin (source: inferred from chat)"}
                    onClick={() => updateTwin((t) => applyProposal(t, p))}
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
