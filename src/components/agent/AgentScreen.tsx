"use client";

// Agent Lessons: the conversation with the agents (left), their plan and trace (right).
// The session itself lives on the server; this tab remembers its id, so a reload or a visit to another page keeps it.

import { useCallback, useEffect, useRef, useState } from "react";
import type { TurnInput } from "@/lib/agents/session";
import type { AgentView, ClaimCheck, Evidence, FeedItem, MapTopic, Reply, TraceEvent } from "@/lib/agents/types";
import type { Citation } from "@/lib/ai/chat";
import { COURSE } from "@/lib/course";
import { sourceLabel } from "@/lib/rag/courses";
import { fetchResources, type Resources } from "@/lib/resources";
import { postWithStatus } from "@/lib/statusStream";
import { getState, useAppState } from "@/lib/store";
import { doubtSlice } from "@/lib/twin";
import { Markdown } from "../Markdown";
import { ResourcePreview } from "../ResourcePreview";
import { Badge, Loading } from "../ui";
import { PauseCard } from "./PauseCard";
import { AgentTag, PlanPanel, TracePanel } from "./SidePanels";

const THREAD_KEY = "ahead-agent-thread";
const EXAMPLES = ["Teach me this", "Teach me fine-tuning and quantization", "Check my notes on fine-tuning", "Are MCP hosts the same as MCP servers?"];
const VERDICT: Record<ClaimCheck["verdict"], { text: string; tone: "green" | "amber" | "red" }> = { supported: { text: "Confirmed", tone: "green" }, contradicted: { text: "Not true", tone: "red" }, not_confirmed: { text: "Not confirmed", tone: "amber" } };
const COVERED: Record<NonNullable<MapTopic["inNotes"]>, { text: string; tone: "green" | "amber" | "red" }> = { covered: { text: "in your notes", tone: "green" }, partly: { text: "partly in your notes", tone: "amber" }, missing: { text: "not in your notes", tone: "red" } };

const emptyView = (threadId: string): AgentView => ({ threadId, goal: null, plan: null, feed: [], trace: [], evidence: [], pause: null, interrupted: false });

function post(threadId: string, input: TurnInput | { type: "load" }, material: { file: string | null; notes: string }, onStatus: (m: string) => void = () => {}, onEvent?: Parameters<typeof postWithStatus>[3]) {
  const { twin } = getState();
  const student = { slice: doubtSlice(twin), detailedPapers: twin.detailedPapers, ...material };
  return postWithStatus<{ view: AgentView | null; demo?: string[] | null }>("/api/agent", { headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId, input, student }) }, onStatus, onEvent);
}

export function AgentScreen() {
  const app = useAppState();
  const [view, setView] = useState<AgentView | null>(null);
  const [busy, setBusy] = useState<string | null>("Loading your session…");
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  /** Typed while the agents were working: sent at their next pause. */
  const [queued, setQueued] = useState<string | null>(null);
  const queue = useRef<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  /** Notes pasted in for this session: the Class Analyst checks them like the others. */
  const [notes, setNotes] = useState("");
  /** The only files in use when the server runs in demo mode. */
  const [demo, setDemo] = useState<string[] | null>(null);
  const [resources, setResources] = useState<Resources | null>(null);
  const [preview, setPreview] = useState<Citation | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctl = new AbortController();
    fetchResources(ctl.signal).then(setResources, () => {}); // without it, only the file picker and source previews are missing
    return () => ctl.abort();
  }, []);

  useEffect(() => {
    let live = true;
    const saved = sessionStorage.getItem(THREAD_KEY);
    const fresh = () => emptyView(crypto.randomUUID());
    void post(saved ?? crypto.randomUUID(), { type: "load" }, { file: null, notes: "" }).then((r) => r, () => null).then((r) => {
      if (!live) return;
      const v = r?.view ?? fresh();
      setDemo(r?.demo ?? null);
      sessionStorage.setItem(THREAD_KEY, v.threadId);
      setView(v);
      setBusy(null);
    });
    return () => {
      live = false;
    };
  }, []);

  const idle = busy === null;
  useEffect(() => {
    const el = scroller.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [view?.feed.length, view?.pause, idle]);

  const onEvent = useCallback((e: { type: string; [key: string]: unknown }) => {
    setView((v) => {
      if (!v) return v;
      if (e.type === "trace") return { ...v, trace: [...v.trace, e.event as TraceEvent] };
      if (e.type === "progress") return { ...v, plan: e.plan as AgentView["plan"], feed: e.feed as FeedItem[], evidence: e.evidence as Evidence[] };
      return v;
    });
  }, []);

  async function run(first: TurnInput) {
    if (!view || busy) return;
    const { threadId } = view;
    setError(null);
    setBusy("Starting…");
    for (let next: TurnInput | null = first; next; ) {
      setView((v) => v && { ...v, pause: null, interrupted: false });
      try {
        const res: { view: AgentView | null } = await post(threadId, next, { file, notes }, setBusy, onEvent);
        if (res.view) setView(res.view);
        next = queue.current ? { type: "say", text: queue.current } : null;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong.");
        // Back to what the server has: the pause is still there, or the run can be continued.
        const saved = await post(threadId, { type: "load" }, { file, notes }).catch(() => null);
        if (saved?.view) setView(saved.view);
        if (queue.current) setInput(queue.current);
        next = null;
      }
      queue.current = null;
      setQueued(null);
    }
    setBusy(null);
  }

  function say(text: string) {
    const t = text.trim();
    if (!t || !view) return;
    setInput("");
    if (!busy) return void run({ type: "say", text: t });
    queue.current = t;
    setQueued(t);
  }

  function restart() {
    const v = emptyView(crypto.randomUUID());
    sessionStorage.setItem(THREAD_KEY, v.threadId);
    setView(v);
    setError(null);
    setInput("");
  }

  if (!app || !view) return <Loading />;

  const openSource = (n: number) => {
    const e = view.evidence.find((x) => x.n === n);
    if (e?.url) window.open(e.url, "_blank", "noopener,noreferrer");
    else if (e?.source) setPreview(e);
  };
  const source = resources?.sources.find((s) => s.key === preview?.source);
  const { pause } = view;

  return (
    <div className="grid grid-cols-1 gap-4 lg:h-full lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_440px]">
      <h1 className="sr-only">Agent lessons: {COURSE.title}</h1>
      <div className="panel flex h-[80dvh] min-h-0 min-w-0 flex-col lg:h-auto">
        <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {view.feed.length === 0 && !busy && (
            <div className="space-y-3 text-sm text-zinc-600">
              <p>Tell the agents what you want to learn. They compare your notes with the lecture and the textbook, plan a lesson for your approval, and teach it section by section. Every sentence is checked against the sources before you see it.</p>
              <div className="flex flex-wrap gap-2">
                {EXAMPLES.map((x) => (
                  <button key={x} type="button" onClick={() => say(x)} className="btn btn-sm">
                    {x}
                  </button>
                ))}
              </div>
            </div>
          )}
          {view.feed.map((f) => (
            <FeedRow key={f.id} item={f} evidence={view.evidence} onCite={openSource} />
          ))}
          {pause && !busy && <PauseCard key={view.trace.length} pause={pause} evidence={view.evidence} onReply={(reply: Reply) => void run({ type: "reply", reply })} />}
          {busy && (
            <p role="status" className="animate-pulse text-sm text-zinc-500">
              {busy}
            </p>
          )}
          {queued && <p className="text-xs text-zinc-600">At the next pause, the agents get: “{queued}”</p>}
          {(error || (view.interrupted && !busy)) && (
            <div role="alert" className="space-y-2 border-2 border-black bg-red-100 p-3 text-sm text-red-900">
              <p>{error ?? "The last step was interrupted."}</p>
              {view.interrupted && !busy && (
                <button type="button" onClick={() => void run({ type: "continue" })} className="btn btn-sm btn-gold">
                  Continue
                </button>
              )}
            </div>
          )}
        </div>
        <div className="space-y-2 border-t-[3px] border-black p-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              say(input);
            }}
            className="flex gap-2"
          >
            <input
              aria-label="Message to the agents"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={1000}
              placeholder={busy ? "Change your mind? They'll hear it at the next pause…" : pause?.kind === "clarify" ? "Your answer…" : view.feed.length ? "Ask, or change the goal: “skip LoRA, show me the memory maths”" : "What do you want to learn?"}
              className="min-w-0 flex-1 px-3 py-2 text-sm"
            />
            <button disabled={!input.trim()} className="btn btn-go disabled:opacity-40">
              Send
            </button>
          </form>
          <details className="text-xs text-zinc-600">
            <summary className="cursor-pointer">Add my own notes to check{notes.trim() ? ` (${notes.trim().split(/\s+/).length} words added)` : ""}</summary>
            <textarea
              aria-label="My own notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={3000}
              rows={3}
              placeholder="Paste notes here before you ask for a lesson. They are compared with the lecture and the textbook, and only used in this session."
              className="mt-1 w-full px-2 py-1.5 text-sm"
            />
          </details>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600">
            <label className="flex min-w-0 items-center gap-2">
              Material
              <select value={file ?? ""} onChange={(e) => setFile(e.target.value || null)} className="min-w-0 max-w-64 px-1 py-0.5 text-xs">
                <option value="">{demo ? `Demo topic only (${demo.length} files)` : "All course material"}</option>
                {resources?.sources.filter((s) => !demo || demo.includes(s.key)).map((s) => (
                  <option key={s.key} value={s.key}>
                    Only: {sourceLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={restart} disabled={!!busy || view.feed.length === 0} className="btn btn-sm disabled:opacity-40">
              New session
            </button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col gap-4">
        <PlanPanel plan={view.plan} />
        <TracePanel trace={view.trace} />
      </div>
      {source && (
        <ResourcePreview
          key={source.key}
          source={source}
          cite={preview}
          onClose={() => setPreview(null)}
          onAsk={() => {
            setFile(source.key);
            setPreview(null);
          }}
        />
      )}
    </div>
  );
}

function Sources({ numbers, evidence, onCite }: { numbers: number[]; evidence: Evidence[]; onCite: (n: number) => void }) {
  return (
    <ul className="space-y-1 text-xs">
      {evidence
        .filter((e) => numbers.includes(e.n))
        .map((e) => (
          <li key={e.n}>
            <button type="button" onClick={() => onCite(e.n)} disabled={!e.url && !e.source} title={e.passage} className="text-left text-zinc-600 underline decoration-dotted underline-offset-2 hover:text-zinc-900 disabled:no-underline">
              <span className="font-semibold text-indigo-700">[{e.n}]</span> {e.label}
              {e.section ? ` · ${e.section}` : ""}
            </button>
          </li>
        ))}
    </ul>
  );
}

function FeedRow({ item, evidence, onCite }: { item: FeedItem; evidence: Evidence[]; onCite: (n: number) => void }) {
  switch (item.kind) {
    case "student":
      return (
        <div className="flex justify-end">
          <p className="max-w-[85%] bg-zinc-900 px-4 py-2 text-sm text-white">{item.text}</p>
        </div>
      );
    case "note":
      return (
        <div className="flex items-start gap-2 text-sm text-zinc-800">
          <AgentTag who={item.agent} />
          <p className="[overflow-wrap:anywhere]">{item.text}</p>
        </div>
      );
    case "section":
      return (
        <article className="space-y-2 border-l-4 border-grass pl-3 text-sm text-zinc-800">
          <div className="flex flex-wrap items-center gap-2">
            <AgentTag who="tutor" />
            <h2 className="text-base font-bold">{item.title}</h2>
            <Badge tone="green">{item.checked} statements verified</Badge>
          </div>
          <Markdown text={item.markdown} onCite={onCite} />
          {item.conflicts.map((c) => (
            <div key={`${c.a}-${c.b}-${c.topic}`} className="border-2 border-black bg-amber-100 p-2 text-amber-900">
              <p className="font-bold">Sources disagree: {c.topic}</p>
              <p>
                [{c.a}] {c.aClaim}
              </p>
              <p>
                [{c.b}] {c.bClaim}
              </p>
              {(c.choice === "a" || c.choice === "b") && <p className="text-xs">You chose to follow [{c[c.choice]}].</p>}
            </div>
          ))}
          {item.removed.length > 0 && (
            <details open className="border-2 border-black bg-red-100 p-2 text-xs text-red-900">
              <summary className="cursor-pointer font-bold">
                The Verifier removed {item.removed.length} {item.removed.length === 1 ? "sentence" : "sentences"}
              </summary>
              <ul className="mt-1 space-y-1">
                {item.removed.map((r) => (
                  <li key={r.text}>
                    <s>{r.text}</s> {r.verdict === "contradicted" ? "Contradicts the sources" : "Not in the sources"}: {r.why}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <Sources numbers={[...item.citations, ...item.conflicts.flatMap((c) => [c.a, c.b])]} evidence={evidence} onCite={onCite} />
        </article>
      );
    case "class":
      return (
        <article className="space-y-2 border-l-4 border-dirt pl-3 text-sm text-zinc-800">
          <AgentTag who="class_analyst" />
          {item.report.gaps.length > 0 && (
            <div>
              <h2 className="font-bold">In the lecture, but missing from your notes</h2>
              <ul className="list-disc pl-5">
                {item.report.gaps.map((g) => (
                  <li key={g.point}>
                    <Markdown text={`${g.point} [${g.n}]`} onCite={onCite} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {item.report.corrections.length > 0 && (
            <p className="text-xs text-zinc-600">
              Repaired in the transcript:{" "}
              {item.report.corrections.map((c) => `“${c.heard}” → ${c.meant}`).join("; ")}
            </p>
          )}
          {!item.report.gaps.length && <p>No gaps found in your notes compared to the lecture.</p>}
        </article>
      );
    case "map":
      return (
        <article className="space-y-2 border-l-4 border-indigo-400 pl-3 text-sm text-zinc-800">
          <div className="flex flex-wrap items-center gap-2">
            <AgentTag who="matcher" />
            <h2 className="font-bold">Topic map</h2>
          </div>
          <ul className="space-y-1">
            {item.topics.map((t) => (
              <li key={t.id}>
                <span className="font-semibold">{t.title}</span> {t.inNotes && <Badge tone={COVERED[t.inNotes].tone}>{COVERED[t.inNotes].text}</Badge>}
                <Markdown text={`${t.gap ?? t.summary} ${t.evidence.map((n) => `[${n}]`).join("")}`} onCite={onCite} />
              </li>
            ))}
          </ul>
          {item.conflicts.length > 0 && <p className="font-semibold text-red-800">{item.conflicts.length === 1 ? "One contradiction" : `${item.conflicts.length} contradictions`} found: you decide below which source to follow.</p>}
        </article>
      );
    case "check":
      return (
        <article className="space-y-2 border-l-4 border-gold pl-3 text-sm text-zinc-800">
          <div className="flex flex-wrap items-center gap-2">
            <AgentTag who={item.check.by} />
            <Badge tone={VERDICT[item.check.verdict].tone}>{VERDICT[item.check.verdict].text}</Badge>
            <h2 className="font-bold">{item.check.claim}</h2>
          </div>
          <Markdown text={item.check.statement} onCite={onCite} />
          <Sources numbers={item.check.citations} evidence={evidence} onCite={onCite} />
        </article>
      );
    case "export":
      return (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <AgentTag who="tutor" />
          {item.files.map((f) => (
            <a key={f.id} href={`/api/agent/export/${f.id}`} download={f.name} className="btn btn-sm btn-gold">
              Download {f.name}
            </a>
          ))}
        </div>
      );
  }
}
