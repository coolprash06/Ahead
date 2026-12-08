"use client";

// Your Twin: how Ahead thinks the student learns, their level per topic, and
// what it learned from chats, each with its source. The student can edit
// preferences, levels and approaches; the Twin Curator never overwrites those (twin.ts).

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PRIVACY_NOTE } from "@/lib/brand";
import { MATERIAL, prerequisitesOf, TOPIC_NAMES } from "@/lib/rag/courses";
import { postWithStatus } from "@/lib/statusStream";
import { getState, resetState, updateTwin, useAppState } from "@/lib/store";
import {
  approachSummary,
  DEPTHS,
  describeProposal,
  editApproach,
  editLearning,
  editPhrasing,
  editRules,
  editTopicLevel,
  fallbackSummary,
  LEVELS,
  PHRASINGS,
  recurringTopics,
  saveInstructions,
  sourceTag,
  STYLE_LABEL,
  STYLES,
  summaryContext,
  topicLevel,
  weakTopics,
  type Depth,
  type ExplanationStyle,
  type Level,
  type LevelEstimate,
  type Phrasing,
  type SourceTag,
  type Twin,
} from "@/lib/twin";
import { InstructionsFlow } from "./InstructionsFlow";
import { RuleEditor } from "./RuleEditor";
import { TwinStage } from "./twin3d/TwinStage";
import { Badge, Card, Chip, InventorySlot, LEVEL_TONE, Loading, Tabs, type IconName } from "./ui";

const TAG_STYLE: Record<SourceTag, string> = {
  "set by you": "bg-zinc-900 text-white",
  "you told us": "bg-sky-50 text-sky-800 ring-1 ring-inset ring-sky-200",
  "inferred from chat": "bg-indigo-50 text-indigo-800 ring-1 ring-inset ring-indigo-200",
  "learned from usage": "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200",
  "not known yet": "bg-zinc-100 text-zinc-500 ring-1 ring-inset ring-zinc-200",
};
const TAG_HELP: Record<SourceTag, string> = {
  "set by you": "You edited this here. Ahead will never overwrite it.",
  "you told us": "From the instructions you wrote.",
  "inferred from chat": "Proposed by the Twin Curator after a doubt-chat session; you accepted it.",
  "learned from usage": "Learned from your questions and check answers.",
  "not known yet": "Ahead fills this in as you chat.",
};
const UNKNOWN = "not known yet";

export function TwinView() {
  const s = useAppState();
  if (!s) return <Loading />;
  return <TwinInner twin={s.twin} />;
}

function TwinInner({ twin }: { twin: Twin }) {
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <TwinStage />
        <CharacterSheet twin={twin} />
      </div>
      <TwinTabs twin={twin} />
      <p className="text-[11px] leading-snug text-zinc-500">{PRIVACY_NOTE}</p>
      <button type="button" onClick={() => window.confirm("Delete everything Ahead knows about you and start again?") && resetState()} className="btn btn-sm">
        Reset my twin
      </button>
    </div>
  );
}

// ---------------- profile card ----------------

function CharacterSheet({ twin }: { twin: Twin }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const asked = useRef(false);
  const known = summaryContext(twin) !== "";
  const stale = known && (!twin.summary || twin.summary.at < twin.updatedAt);

  const refresh = useCallback(async () => {
    setErr(null);
    setBusy("Writing your summary…");
    try {
      const { updatedAt } = getState().twin;
      const res = await postWithStatus<{ summary: string }>(
        "/api/twin-summary",
        { headers: { "content-type": "application/json" }, body: JSON.stringify({ profile: summaryContext(getState().twin) }) },
        setBusy,
      );
      // Stamped with the twin it describes: a later change makes it stale.
      updateTwin((t) => ({ ...t, summary: { text: res.summary, at: updatedAt } }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't write the summary.");
    } finally {
      setBusy(null);
    }
  }, []);

  // First summary only, and only once there is something to summarise.
  useEffect(() => {
    if (known && !twin.summary && !asked.current) {
      asked.current = true;
      void refresh();
    }
  }, [known, twin.summary, refresh]);

  const weak = weakTopics(twin);

  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b-[3px] border-black bg-bedrock px-4 py-3 text-paper">
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">Your Twin</h1>
        <p className="mt-3 text-base font-medium leading-snug">{twin.summary?.text ?? fallbackSummary(twin)}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#d6d0c2]">
          <span>{twin.summary ? "AI summary of your twin" : "Summary from your twin's fields"}</span>
          {busy ? (
            <span className="animate-pulse">{busy}</span>
          ) : (
            stale && (
              <button onClick={() => void refresh()} className="btn btn-sm btn-gold">
                {twin.summary ? "Your twin changed: refresh summary" : "Write AI summary"}
              </button>
            )
          )}
          {err && <span className="text-amber-200">{err}</span>}
        </div>
      </div>
      <div className="px-4 py-3">
        <h2 className="mb-1.5 text-sm font-bold">Weak topics</h2>
        <div className="flex flex-wrap gap-1.5">
          {weak.length === 0 && <span className="text-sm text-zinc-600">None found yet</span>}
          {weak.map((x) => (
            <Chip key={x} tone="red">
              {x}
            </Chip>
          ))}
        </div>
      </div>
    </Card>
  );
}

function Tag({ tag }: { tag: SourceTag }) {
  return (
    <span title={TAG_HELP[tag]} className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${TAG_STYLE[tag]}`}>
      {tag}
    </span>
  );
}

// ---------------- how you learn ----------------

interface TraitDef {
  path: string;
  label: string;
  icon: IconName;
  value: string;
  editor: (done: () => void) => React.ReactNode;
}

function reasonFor(twin: Twin, path: string): string {
  const tag = sourceTag(twin, path);
  if (tag === "set by you") return `You set this on ${new Date(twin.edited[path]!).toLocaleDateString(undefined, { day: "numeric", month: "short" })}. Ahead won't change it.`;
  if (tag === "you told us") return "From the instructions you wrote. Ahead won't change it.";
  if (tag === "inferred from chat") return "From a doubt-chat session (you accepted it).";
  return "Not known yet: Ahead suggests a value once your chats show one, or you can set it now.";
}

/** Preferences as inventory slots; clicking one opens its reason, source and editor below the grid. */
function HowYouLearn({ twin }: { twin: Twin }) {
  const [sel, setSel] = useState<string | null>(null);
  const { styles, depth, mathComfort, prefersCode } = twin.learning;
  const { phrasing } = twin.doubts;
  const items: TraitDef[] = [
    { path: "learning.styles", label: "Explain it to me with", icon: "bulb", value: styles.map((x) => STYLE_LABEL[x]).join(", ") || UNKNOWN, editor: (done) => <EditMulti value={styles} options={[...STYLES]} labels={STYLE_LABEL} onSave={(v) => (updateTwin((t) => editLearning(t, "styles", v as ExplanationStyle[])), done())} /> },
    { path: "learning.depth", label: "Answer length", icon: "book", value: depth ?? UNKNOWN, editor: (done) => <EditSelect value={depth ?? ""} options={["", ...DEPTHS]} onSave={(v) => (updateTwin((t) => editLearning(t, "depth", (v || null) as Depth | null)), done())} /> },
    { path: "learning.mathComfort", label: "Comfort with maths", icon: "bulb", value: mathComfort ? `${mathComfort}/5` : UNKNOWN, editor: (done) => <EditSelect value={mathComfort ? String(mathComfort) : ""} options={["", "1", "2", "3", "4", "5"]} onSave={(v) => (updateTwin((t) => editLearning(t, "mathComfort", v ? Number(v) : null)), done())} /> },
    { path: "learning.prefersCode", label: "Likes code snippets", icon: "book", value: prefersCode === null ? UNKNOWN : prefersCode ? "yes" : "no", editor: (done) => <EditSelect value={prefersCode === null ? "" : prefersCode ? "yes" : "no"} options={["", "yes", "no"]} onSave={(v) => (updateTwin((t) => editLearning(t, "prefersCode", v ? v === "yes" : null)), done())} /> },
    { path: "doubts.phrasing", label: "How you ask questions", icon: "bulb", value: phrasing ?? UNKNOWN, editor: (done) => <EditSelect value={phrasing ?? ""} options={["", ...PHRASINGS]} onSave={(v) => (updateTwin((t) => editPhrasing(t, (v || null) as Phrasing | null)), done())} /> },
  ];
  const item = items.find((x) => x.path === sel);
  return (
    <Card>
      <h2 className="mb-2 font-pixel text-xs">How you learn</h2>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((it) => (
          <InventorySlot
            key={it.path}
            icon={it.icon}
            value={it.value}
            label={it.label}
            tone={sourceTag(twin, it.path) === "set by you" ? "warn" : "plain"}
            onClick={() => setSel(sel === it.path ? null : it.path)}
            active={sel === it.path}
            title="Show why, the source, and edit"
          />
        ))}
      </div>
      {item && <TraitDetail key={item.path} twin={twin} item={item} />}
    </Card>
  );
}

function TraitDetail({ twin, item }: { twin: Twin; item: TraitDef }) {
  const [editing, setEditing] = useState(false);
  const tag = sourceTag(twin, item.path);
  return (
    <div className="mt-2.5 border-[3px] border-black bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{item.label}</span>
        <span className="text-sm text-zinc-700">{item.value}</span>
        <Tag tag={tag} />
        <button type="button" onClick={() => setEditing(!editing)} className="btn btn-sm ml-auto">
          {editing ? "Cancel" : "Edit"}
        </button>
      </div>
      {editing ? <div className="mt-2">{item.editor(() => setEditing(false))}</div> : <p className="mt-1 text-sm text-zinc-600">{reasonFor(twin, item.path)}</p>}
    </div>
  );
}

// ---------------- tabs ----------------

const TABS = ["learn", "instructions", "topics", "works", "learned"] as const;
type TwinTab = (typeof TABS)[number];

/** Everything below the hero, one tab at a time. The tab is in the URL, so the Study screen can link to one. */
function TwinTabs({ twin }: { twin: Twin }) {
  const param = useSearchParams().get("tab");
  const tab = TABS.find((x) => x === param) ?? "learn";
  return (
    <div className="space-y-3">
      <Tabs<TwinTab>
        value={tab}
        onChange={(t) => window.history.replaceState(null, "", `?tab=${t}`)}
        tabs={[
          { id: "learn", label: "How you learn", icon: "bulb" },
          { id: "instructions", label: "Your instructions", icon: "book" },
          { id: "topics", label: "Topic levels", icon: "book" },
          { id: "works", label: "What works", icon: "bulb" },
          { id: "learned", label: "What Ahead learned", icon: "check", count: twin.pending.length },
        ]}
      />
      {tab === "learn" && <HowYouLearn twin={twin} />}
      {tab === "instructions" && <YourInstructions twin={twin} />}
      {tab === "topics" && <TopicLevels twin={twin} />}
      {tab === "works" && (
        <>
          <WhatWorks twin={twin} />
          <DoubtPatterns twin={twin} />
        </>
      )}
      {tab === "learned" && <Timeline twin={twin} />}
    </div>
  );
}

// ---------------- your instructions ----------------

function YourInstructions({ twin }: { twin: Twin }) {
  const [rewriting, setRewriting] = useState(false);
  const { rawText, rules } = twin.instructions;
  if (rewriting) {
    return (
      <Card>
        <h2 className="mb-2 font-pixel text-xs">Rewrite from text</h2>
        <InstructionsFlow
          initialText={rawText}
          note={rules.length ? "Saving replaces all your current rules, including ones added from chats." : undefined}
          onSave={(text, next, learning) => {
            updateTwin((t) => saveInstructions(t, text, next, learning));
            setRewriting(false);
          }}
          exit={{ label: "Cancel", onClick: () => setRewriting(false) }}
        />
      </Card>
    );
  }
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-pixel text-xs">Your instructions</h2>
        <p className="mt-1 text-sm text-zinc-600">The tutor follows these rules in every chat.</p>
      </div>
      <RuleEditor
        rules={rules}
        onChange={(next) => updateTwin((t) => editRules(t, next))}
        footer={(editing) => (
          <button type="button" disabled={editing} onClick={() => setRewriting(true)} className="btn btn-gold disabled:opacity-40">
            Rewrite from text
          </button>
        )}
      />
      <div>
        <h3 className="mb-1 text-sm font-bold">What you wrote</h3>
        {rawText ? (
          <blockquote className="whitespace-pre-wrap border-l-4 border-black pl-3 text-sm text-zinc-700 [overflow-wrap:anywhere]">{rawText}</blockquote>
        ) : (
          <p className="text-sm text-zinc-600">Nothing yet. Use “Rewrite from text” to describe how you want to be taught.</p>
        )}
      </div>
    </Card>
  );
}

// ---------------- small editors ----------------

const inputCls = "rounded border border-zinc-300 px-2 py-1 text-xs outline-none focus:border-zinc-500";
const saveCls = "rounded bg-zinc-900 px-2 py-1 text-xs text-white";

function EditSelect({ value, options, labels, onSave }: { value: string; options: string[]; labels?: Record<string, string>; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <form onSubmit={(e) => (e.preventDefault(), onSave(v))} className="flex items-center gap-1.5">
      <select value={v} onChange={(e) => setV(e.target.value)} className={inputCls} autoFocus>
        {options.map((o) => (
          <option key={o} value={o}>
            {o ? (labels?.[o] ?? o) : "not set"}
          </option>
        ))}
      </select>
      <button className={saveCls}>Save</button>
    </form>
  );
}

function EditMulti({ value, options, labels, onSave }: { value: string[]; options: string[]; labels?: Record<string, string>; onSave: (v: string[]) => void }) {
  const [v, setV] = useState(value);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {options.map((o) => {
        const on = v.includes(o);
        return (
          <button key={o} type="button" onClick={() => setV(on ? v.filter((x) => x !== o) : [...v, o])} className={`rounded-full border px-2 py-0.5 text-xs ${on ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 text-zinc-600"}`}>
            {labels?.[o] ?? o}
          </button>
        );
      })}
      <button onClick={() => onSave(v)} className={saveCls}>
        Save
      </button>
    </div>
  );
}

// ---------------- what works for you ----------------

function WhatWorks({ twin }: { twin: Twin }) {
  const sum = approachSummary(twin);
  const w = twin.approaches.worked;
  const f = twin.approaches.failed;
  return (
    <Card>
      <h2 className="font-pixel text-xs">What works for you</h2>
      <p className="mb-3 text-[11px] text-zinc-500">From your answers to the doubt chat&apos;s check questions: an approach &quot;landed&quot; when you got the check right after it.</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {STYLES.map((st) => {
          const verdict = sum.worked.includes(st) ? "worked" : sum.failed.includes(st) ? "failed" : null;
          const pinned = twin.approachPins[st];
          const tag: SourceTag = pinned ? "set by you" : twin.sources[`approaches.worked.${st}`] === "chat" || twin.sources[`approaches.failed.${st}`] === "chat" ? "inferred from chat" : (w[st] ?? 0) + (f[st] ?? 0) > 0 ? "learned from usage" : "not known yet";
          const tone = verdict === "worked" ? "border-emerald-200 bg-emerald-50/60" : verdict === "failed" ? "border-red-200 bg-red-50/60" : "border-zinc-200";
          return (
            <li key={st} className={`rounded-lg border p-2.5 ${tone}`}>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium capitalize">{STYLE_LABEL[st]}</span>
                <span className="ml-auto">
                  <Tag tag={tag} />
                </span>
              </div>
              <p className="text-[11px] text-zinc-600">
                {verdict === "worked" ? "Lands for you. " : verdict === "failed" ? "Doesn't land for you: Ahead avoids it. " : "No clear signal yet. "}
                {!pinned && `Landed ${w[st] ?? 0}×, missed ${f[st] ?? 0}×.`}
              </p>
              <div className="mt-1 flex gap-1.5 text-[11px]">
                <button onClick={() => updateTwin((t) => editApproach(t, st, "worked"))} className={`rounded border px-1.5 ${pinned === "worked" ? "border-emerald-600 bg-emerald-600 text-white" : "border-zinc-300"}`}>
                  Works for me
                </button>
                <button onClick={() => updateTwin((t) => editApproach(t, st, "failed"))} className={`rounded border px-1.5 ${pinned === "failed" ? "border-red-600 bg-red-600 text-white" : "border-zinc-300"}`}>
                  Doesn&apos;t
                </button>
                {pinned && (
                  <button onClick={() => updateTwin((t) => editApproach(t, st, null))} className="text-zinc-500 underline">
                    use chat results
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function DoubtPatterns({ twin }: { twin: Twin }) {
  const recurring = recurringTopics(twin);
  return (
    <Card>
      <h2 className="font-pixel text-xs">Doubt patterns</h2>
      <p className="mb-3 text-[11px] text-zinc-500">Topics you keep coming back to with questions.</p>
      <div className="flex flex-wrap gap-1.5">
        {recurring.length === 0 && <span className="text-sm text-zinc-600">Nothing yet</span>}
        {recurring.map((x) => (
          <Chip key={x} tone="amber">
            {x}
          </Chip>
        ))}
      </div>
    </Card>
  );
}

// ---------------- timeline ----------------

function Timeline({ twin }: { twin: Twin }) {
  const items = [...twin.history].reverse();
  return (
    <Card>
      <h2 className="font-pixel text-xs">What Ahead has learned</h2>
      <p className="mb-3 text-[11px] text-zinc-500">After each doubt-chat session the Twin Curator proposes updates, quoting what you said. Nothing changes until you accept.</p>
      {twin.pending.length > 0 && (
        <Link href="/" className="mb-3 block rounded-md bg-indigo-50 px-2 py-1.5 text-xs text-indigo-800 hover:bg-indigo-100">
          {twin.pending.length} proposal{twin.pending.length === 1 ? "" : "s"} waiting for you →
        </Link>
      )}
      {items.length === 0 ? (
        <p className="text-xs text-zinc-500">Nothing yet. Ask a few doubts, then end the session.</p>
      ) : (
        <ol className="relative space-y-3 border-l border-zinc-200 pl-4">
          {items.map((e) => (
            <li key={e.id + e.decidedAt} className="relative">
              <span className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ring-2 ring-white ${e.outcome === "accepted" ? "bg-emerald-500" : "bg-zinc-400"}`} />
              <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                <span>{new Date(e.decidedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
                <Badge tone={e.outcome === "accepted" ? "green" : "zinc"}>{e.outcome}</Badge>
                <span>{Math.round(e.confidence * 100)}% sure</span>
              </div>
              <p className={`text-sm ${e.outcome === "rejected" ? "text-zinc-500 line-through decoration-zinc-300" : "text-zinc-900"}`}>{describeProposal(e)}</p>
              <blockquote className="mt-0.5 border-l-2 border-indigo-200 pl-2 text-xs italic text-zinc-600">You said: “{e.evidence}”</blockquote>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// ---------------- topic levels ----------------

function TopicLevels({ twin }: { twin: Twin }) {
  const levels = TOPIC_NAMES.map((name) => ({ name, est: topicLevel(twin, name) }));
  const weak = weakTopics(twin);
  const count = (l: Level | null) => levels.filter((x) => x.est.level === l).length;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-1.5">
        <h2 className="mr-auto font-pixel text-xs">Topic levels</h2>
        {LEVELS.map((l) => (
          <Badge key={l} tone={LEVEL_TONE[l]}>{`${count(l)} ${l}`}</Badge>
        ))}
        <Badge tone="zinc">{`${count(null)} not assessed`}</Badge>
      </div>
      <p className="mb-2 text-[11px] text-zinc-500">Levels update from your check answers and the chat updates you accept. You can also set one yourself.</p>
      <ul className="divide-y divide-zinc-100">
        {levels.map((x) => (
          <TopicRow key={x.name} topic={x.name} est={x.est} weak={weak} />
        ))}
      </ul>
    </Card>
  );
}

const LEVEL_SELECT: Record<Level, string> = {
  beginner: "bg-red-50 text-red-700 ring-red-200",
  intermediate: "bg-amber-50 text-amber-800 ring-amber-200",
  advanced: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

/** `weak`: the student's weak topics, to flag shaky prerequisites. */
function TopicRow({ topic, est, weak }: { topic: string; est: LevelEstimate; weak: string[] }) {
  const summary = MATERIAL.meta.topics.find((t) => t.name === topic)?.summary;
  const prereqs = prerequisitesOf([topic]);
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-zinc-900">{topic}</div>
        {summary && <div className="text-xs text-zinc-600">{summary}</div>}
        <div className="text-[11px] text-zinc-500">{est.why}</div>
        {prereqs.length > 0 && (
          <div className="text-[11px] text-zinc-500">
            builds on:{" "}
            {prereqs.map((p, i) => (
              <span key={p} className={weak.includes(p) ? "font-semibold text-red-700" : ""}>
                {i > 0 && ", "}
                {p}
                {weak.includes(p) && " (weak for you)"}
              </span>
            ))}
          </div>
        )}
      </div>
      <Tag tag={est.tag} />
      <select
        value={est.level ?? ""}
        aria-label={`Your level on ${topic}`}
        onChange={(e) => updateTwin((t) => editTopicLevel(t, topic, e.target.value as Level))}
        className={`rounded-md border-0 px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${est.level ? LEVEL_SELECT[est.level] : "bg-zinc-100 text-zinc-600 ring-zinc-200"}`}
        title="Change your level on this topic"
      >
        {!est.level && (
          <option value="" disabled>
            not assessed
          </option>
        )}
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
      {est.tag === "set by you" ? (
        <button onClick={() => updateTwin((t) => editTopicLevel(t, topic, null))} className="text-[11px] text-zinc-500 underline" title="Go back to Ahead's estimate">
          reset
        </button>
      ) : (
        <span className="w-[30px]" />
      )}
    </li>
  );
}
