"use client";

// Your Twin: everything Ahead believes about the student, why, and where it
// came from, with every field editable. Edits are marked "set by you" and the
// behaviour learner / Twin Curator never overwrite them (twin.ts).
// Also hosts onboarding: grades + CGPA, and the free-text situation the LLM
// turns into reviewable changes (any point in the semester).

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PRIVACY_NOTE } from "@/lib/brand";
import type { ParsedSituation } from "@/lib/ai/onboard";
import { postWithStatus } from "@/lib/statusStream";
import { getState, update, useAppState } from "@/lib/store";
import {
  approachSummary,
  blankCourse,
  editSubjectApproach,
  editSubjectProfile,
  effectiveLearning,
  profilePath,
  STRENGTHS,
  subjectProfile,
  subjectStrength,
  type Strength,
  coursePercent,
  describeProposal,
  editApproach,
  editCourse,
  editPhrasing,
  editTopicLevel,
  editTrait,
  fallbackSummary,
  GOALS,
  GRADES,
  learnBehaviour,
  LEVELS,
  sourceTag,
  STUDY_TIMES,
  STYLE_LABEL,
  STYLES,
  summaryContext,
  topicLevel,
  twinCourse,
  type ExplanationStyle,
  type GradeEntry,
  type Level,
  type SourceTag,
  type Twin,
  type TwinCourse,
} from "@/lib/twin";
import { MATERIAL, materialFor, notesCoverage } from "@/lib/rag/courses";
import type { AppState, Course } from "@/lib/types";
import { STRENGTH_TONE } from "./SubjectsView";
import { Badge, Card, Chip, CourseChip, InventorySlot, Loading, SegmentedBar, Tabs, type IconName } from "./ui";
import { TwinStage } from "./twin3d/TwinStage";

const LEVEL_TONE: Record<Level, "red" | "amber" | "green"> = { beginner: "red", intermediate: "amber", advanced: "green" };
const TAG_STYLE: Record<SourceTag, string> = {
  "set by you": "bg-zinc-900 text-white",
  "you told us": "bg-sky-50 text-sky-800 ring-1 ring-inset ring-sky-200",
  inferred: "bg-violet-50 text-violet-800 ring-1 ring-inset ring-violet-200",
  "inferred from chat": "bg-indigo-50 text-indigo-800 ring-1 ring-inset ring-indigo-200",
  "learned from usage": "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200",
  default: "bg-zinc-100 text-zinc-500 ring-1 ring-inset ring-zinc-200",
};
const TAG_HELP: Record<SourceTag, string> = {
  "set by you": "You edited this here. Ahead will never overwrite it.",
  "you told us": "From what you entered or wrote.",
  inferred: "Read by the AI from what you wrote about your situation.",
  "inferred from chat": "Proposed by the Twin Curator after a doubt-chat session; you accepted it.",
  "learned from usage": "Learned from how you actually use Ahead (tasks, check questions).",
  default: "No information yet: a neutral starting value.",
};
const GOAL_LABEL: Record<Twin["goals"]["primary"], string> = { pass: "Just pass", "grade-up": "Improve my grades", top: "Top grades", "catch-up": "Catch up" };
const PHRASINGS = ["vague", "precise", "conceptual", "procedural"] as const;

const setTwin = (fn: (t: Twin) => Twin) => update((x) => (x.twin ? { ...x, twin: fn(x.twin) } : x));
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function TwinView() {
  const s = useAppState();
  if (!s) return <Loading />;
  if (!s.twin) return <Card>No twin yet.</Card>;
  return <TwinInner s={s} twin={s.twin} />;
}

function TwinInner({ s, twin }: { s: AppState; twin: Twin }) {
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <TwinStage />
        </div>
        <CharacterSheet s={s} twin={twin} />
      </div>
      <TwinTabs s={s} twin={twin} />
      <p className="text-[11px] leading-snug text-zinc-500">{PRIVACY_NOTE}</p>
    </div>
  );
}

// ---------------- profile card ----------------

function CharacterSheet({ s, twin }: { s: AppState; twin: Twin }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const asked = useRef(false);
  const stale = !twin.summary || twin.summary.at < twin.updatedAt;

  async function refresh() {
    setErr(null);
    setBusy("Writing your summary…");
    try {
      const res = await postWithStatus<{ summary: string }>(
        "/api/twin-summary",
        { headers: { "content-type": "application/json" }, body: JSON.stringify({ profile: summaryContext(getState()) }) },
        setBusy,
      );
      // Stamp after updatedAt so the summary isn't immediately "stale".
      update((x) => (x.twin ? { ...x, twin: { ...x.twin, summary: { text: res.summary, at: new Date(Date.now() + 1000).toISOString() } } } : x));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't write the summary.");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    if (!twin.summary && !asked.current) {
      asked.current = true;
      void refresh();
    }
  }, [twin.summary]);

  const b = twin.behaviour;
  const a = approachSummary(twin);
  const chips = [
    b.eveOfDeadline ? "Eve-of-deadline worker" : b.procrastination >= 0.5 ? "Late starter" : "Starts early",
    b.estimateFactor > 1.1 ? `Tasks take ${b.estimateFactor.toFixed(1)}× the estimate` : null,
    a.worked.length ? `Learns via ${a.worked.map((x) => STYLE_LABEL[x]).join(", ")}` : null,
    b.preferredStudyTime ? `${b.preferredStudyTime} studier` : null,
  ].filter((x): x is string => !!x);

  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b-[3px] border-black bg-bedrock px-4 py-3 text-paper">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">Your Twin</h1>
            <p className="mt-1 text-xs text-[#d6d0c2]">
              {s.isDemo ? "Demo student" : s.profile.name} · {s.profile.program} · year {s.profile.year}
              {twin.context.weekOfSemester ? ` · week ${twin.context.weekOfSemester}` : ""}
            </p>
          </div>
          <div className="ml-auto text-right text-sm">
            <div className="font-pixel text-lg text-gold">{twin.academics.cgpa ?? "–"}</div>
            <div className="mt-1 text-xs text-[#d6d0c2]">CGPA{twin.academics.targetCgpa ? ` → aiming for ${twin.academics.targetCgpa}` : ""}</div>
          </div>
        </div>
        <p className="mt-3 text-base font-medium leading-snug">“{busy && !twin.summary ? fallbackSummary(twin) : (twin.summary?.text ?? fallbackSummary(twin))}”</p>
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
      <div className="space-y-3 px-4 py-3">
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <Chip key={c}>{c}</Chip>
            ))}
          </div>
        )}
        <SubjectStats s={s} twin={twin} />
      </div>
    </Card>
  );
}

function Tag({ tag, n }: { tag: SourceTag; n?: number }) {
  return (
    <span title={TAG_HELP[tag]} className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${TAG_STYLE[tag]}`}>
      {n != null ? `${n} ` : ""}
      {tag}
    </span>
  );
}

// ---------------- traits ----------------

interface TraitDef {
  path: string;
  label: string;
  value: string;
  editor: (done: () => void) => React.ReactNode;
  /** Plain-English evidence when learned from usage. */
  usage?: string;
}

function reasonFor(twin: Twin, path: string, usage?: string): string {
  const tag = sourceTag(twin, path);
  if (tag === "set by you") return `You set this on ${new Date(twin.edited[path]!).toLocaleDateString(undefined, { day: "numeric", month: "short" })}. Ahead won't change it.`;
  if (tag === "learned from usage") return usage ?? "Learned from how you use Ahead.";
  if (twin.reasons[path]) return twin.reasons[path]!;
  if (tag === "you told us") return "You told us when you set up your twin.";
  if (tag === "inferred") return "Read from what you wrote about your situation.";
  if (tag === "inferred from chat") return "From a doubt-chat session (you accepted it).";
  return usage ?? "No information yet: a neutral starting value.";
}

function Traits({ s, twin }: { s: AppState; twin: Twin }) {
  const b = twin.behaviour;
  const ev = learnBehaviour(s, b).evidence;
  const few = b.basedOnTasks < 5 ? ` (needs 5 finished tasks; you have ${b.basedOnTasks})` : "";
  const work: TraitDef[] = [
    { path: "behaviour.eveOfDeadline", label: "Works on the eve of deadlines", value: b.eveOfDeadline ? "Yes" : "No", usage: ev.eveOfDeadline, editor: (d) => <EditSelect value={b.eveOfDeadline ? "yes" : "no"} options={["yes", "no"]} onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "eveOfDeadline", v === "yes")), d())} /> },
    { path: "behaviour.procrastination", label: "Submission work in the last 3 days", value: pct(b.procrastination), usage: ev.procrastination, editor: (d) => <EditNumber value={Math.round(b.procrastination * 100)} min={0} max={100} suffix="%" onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "procrastination", v / 100)), d())} /> },
    { path: "behaviour.estimateFactor", label: "Tasks take vs. the estimate", value: `${b.estimateFactor.toFixed(1)}×`, usage: ev.estimateFactor, editor: (d) => <EditNumber value={b.estimateFactor} min={0.6} max={2.5} step={0.1} suffix="×" onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "estimateFactor", Math.round(v * 10) / 10)), d())} /> },
    { path: "behaviour.adherence", label: "Tasks done on the day planned", value: pct(b.adherence), usage: ev.adherence, editor: (d) => <EditNumber value={Math.round(b.adherence * 100)} min={0} max={100} suffix="%" onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "adherence", v / 100)), d())} /> },
    { path: "behaviour.deferralRate", label: "Push-backs per task", value: b.deferralRate.toFixed(2), usage: ev.deferralRate, editor: (d) => <EditNumber value={b.deferralRate} min={0} max={5} step={0.1} onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "deferralRate", v)), d())} /> },
    { path: "behaviour.sessionLengthMin", label: "Typical focused session", value: `${b.sessionLengthMin} min`, usage: ev.sessionLengthMin, editor: (d) => <EditNumber value={b.sessionLengthMin} min={15} max={240} step={15} suffix="min" onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "sessionLengthMin", v)), d())} /> },
    { path: "behaviour.preferredStudyTime", label: "Best time to study", value: b.preferredStudyTime ?? "not known yet", usage: ev.preferredStudyTime ?? `Learned once 5 tasks are ticked off in the app${few}.`, editor: (d) => <EditSelect value={b.preferredStudyTime ?? ""} options={["", ...STUDY_TIMES]} onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "preferredStudyTime", (v || null) as Twin["behaviour"]["preferredStudyTime"])), d())} /> },
    { path: "behaviour.weekendWorker", label: "Weekend worker", value: b.weekendWorker ? "Yes" : "No", usage: ev.weekendWorker, editor: (d) => <EditSelect value={b.weekendWorker ? "yes" : "no"} options={["yes", "no"]} onSave={(v) => (setTwin((t) => editTrait(t, "behaviour", "weekendWorker", v === "yes")), d())} /> },
  ];
  const goals: TraitDef[] = [
    { path: "goals.primary", label: "Goal this semester", value: GOAL_LABEL[twin.goals.primary], editor: (d) => <EditSelect value={twin.goals.primary} options={[...GOALS]} labels={GOAL_LABEL} onSave={(v) => (setTwin((t) => editTrait(t, "goals", "primary", v as Twin["goals"]["primary"])), d())} /> },
    { path: "academics.cgpa", label: "CGPA", value: twin.academics.cgpa?.toString() ?? "–", editor: (d) => <EditNumber value={twin.academics.cgpa ?? 0} min={0} max={10} step={0.01} onSave={(v) => (setTwin((t) => editTrait(t, "academics", "cgpa", v)), d())} /> },
    { path: "academics.targetCgpa", label: "Target CGPA", value: twin.academics.targetCgpa?.toString() ?? "–", editor: (d) => <EditNumber value={twin.academics.targetCgpa ?? 0} min={0} max={10} step={0.01} onSave={(v) => (setTwin((t) => editTrait(t, "academics", "targetCgpa", v)), d())} /> },
    { path: "goals.hoursPerWeek", label: "Hours you can study per week", value: twin.goals.hoursPerWeek ? `${twin.goals.hoursPerWeek}h` : "–", editor: (d) => <EditNumber value={twin.goals.hoursPerWeek ?? 20} min={1} max={80} suffix="h" onSave={(v) => (setTwin((t) => editTrait(t, "goals", "hoursPerWeek", v)), d())} /> },
    { path: "context.weekOfSemester", label: "Week of semester", value: twin.context.weekOfSemester?.toString() ?? "–", editor: (d) => <EditNumber value={twin.context.weekOfSemester ?? 1} min={1} max={20} onSave={(v) => (setTwin((t) => editTrait(t, "context", "weekOfSemester", v)), d())} /> },
    { path: "goals.constraints", label: "Constraints", value: twin.goals.constraints.join("; ") || "none", editor: (d) => <EditText value={twin.goals.constraints.join("; ")} placeholder="e.g. part-time job Tue/Thu; fest week 14" onSave={(v) => (setTwin((t) => editTrait(t, "goals", "constraints", v.split(";").map((x) => x.trim()).filter(Boolean))), d())} /> },
  ];
  const l = twin.learning;
  const learn: TraitDef[] = [
    { path: "learning.styles", label: "Explain it to me with", value: l.styles.map((x) => STYLE_LABEL[x]).join(", ") || "–", editor: (d) => <EditMulti value={l.styles} options={[...STYLES]} labels={STYLE_LABEL} onSave={(v) => (setTwin((t) => editTrait(t, "learning", "styles", v as ExplanationStyle[])), d())} /> },
    { path: "learning.depth", label: "Answer length", value: l.depth, editor: (d) => <EditSelect value={l.depth} options={["short", "detailed"]} onSave={(v) => (setTwin((t) => editTrait(t, "learning", "depth", v as "short" | "detailed")), d())} /> },
    { path: "learning.mathComfort", label: "Comfort with maths", value: `${l.mathComfort}/5`, editor: (d) => <EditNumber value={l.mathComfort} min={1} max={5} suffix="/5" onSave={(v) => (setTwin((t) => editTrait(t, "learning", "mathComfort", Math.round(v))), d())} /> },
    { path: "learning.prefersCode", label: "Likes code snippets", value: l.prefersCode ? "Yes" : "No", editor: (d) => <EditSelect value={l.prefersCode ? "yes" : "no"} options={["yes", "no"]} onSave={(v) => (setTwin((t) => editTrait(t, "learning", "prefersCode", v === "yes")), d())} /> },
    { path: "doubts.phrasing", label: "How you ask questions", value: twin.doubts.phrasing ?? "not known yet", usage: "Learned from the questions you ask in the doubt chat.", editor: (d) => <EditSelect value={twin.doubts.phrasing ?? ""} options={["", ...PHRASINGS]} onSave={(v) => (setTwin((t) => editPhrasing(t, (v || null) as Twin["doubts"]["phrasing"])), d())} /> },
  ];
  return (
    <div className="space-y-4">
      <TraitGroup title="How you work" hint={`Learned from ${b.basedOnTasks} finished tasks`} twin={twin} items={work} />
      <TraitGroup title="Goals" twin={twin} items={goals} />
      <TraitGroup title="How you learn" hint="Global defaults: each subject below can override them" twin={twin} items={learn} />
    </div>
  );
}

const PERK_ICON: Record<string, IconName> = {
  "behaviour.eveOfDeadline": "flame",
  "behaviour.procrastination": "flame",
  "behaviour.estimateFactor": "hourglass",
  "behaviour.adherence": "check",
  "behaviour.deferralRate": "hourglass",
  "behaviour.sessionLengthMin": "clock",
  "behaviour.preferredStudyTime": "clock",
  "behaviour.weekendWorker": "check",
  "goals.primary": "shield",
  "academics.cgpa": "shield",
  "academics.targetCgpa": "shield",
  "goals.hoursPerWeek": "clock",
  "context.weekOfSemester": "clock",
  "goals.constraints": "shield",
  "learning.styles": "bulb",
  "learning.depth": "book",
  "learning.mathComfort": "bulb",
  "learning.prefersCode": "book",
  "doubts.phrasing": "bulb",
};

/** A group of perks as inventory slots; clicking one opens its reason, source and editor below the grid. */
function TraitGroup({ title, hint, twin, items }: { title: string; hint?: string; twin: Twin; items: TraitDef[] }) {
  const [sel, setSel] = useState<string | null>(null);
  const item = items.find((x) => x.path === sel);
  return (
    <div>
      <h3 className="mb-2 font-pixel text-[10px]" title={hint}>
        {title}
      </h3>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((it) => {
          const words = it.value.length > 7 && !/^[\d.,×%/ –-]+(min|h)?$/.test(it.value);
          return (
            <InventorySlot
              key={it.path}
              icon={PERK_ICON[it.path]}
              value={it.value}
              sansValue={words}
              label={it.label}
              tone={sourceTag(twin, it.path) === "set by you" ? "warn" : "plain"}
              onClick={() => setSel(sel === it.path ? null : it.path)}
              active={sel === it.path}
              title="Show why, the source, and edit"
            />
          );
        })}
      </div>
      {item && <PerkDetail twin={twin} item={item} />}
    </div>
  );
}

function PerkDetail({ twin, item }: { twin: Twin; item: TraitDef }) {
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
      {editing ? <div className="mt-2">{item.editor(() => setEditing(false))}</div> : <p className="mt-1 text-sm text-zinc-600">{reasonFor(twin, item.path, item.usage)}</p>}
    </div>
  );
}

// ---------------- character sheet: subject bars, topic chips, tabs ----------------

const STRENGTH_BAR: Record<Strength, string> = { weak: "#d7263d", "weak-to-intermediate": "#f2b705", intermediate: "#4dd9e8", strong: "#5da130" };

/** One XP-style bar per subject (8 blocks, 2 per strength step). Reason on hover. */
function SubjectStats({ s, twin }: { s: AppState; twin: Twin }) {
  return (
    <ul className="space-y-2">
      {s.courses.map((c) => {
        const st = subjectStrength(twin, c.id);
        return (
          <li key={c.id} title={`${st.why} (${st.tag})`}>
            <div className="mb-1 flex items-center gap-2">
              <CourseChip course={c} />
              <span className="ml-auto font-pixel text-[10px] uppercase">{st.level.replace("weak-to-intermediate", "weak+")}</span>
            </div>
            <SegmentedBar filled={(STRENGTHS.indexOf(st.level) + 1) * 2} segments={8} color={STRENGTH_BAR[st.level]} label={`${c.title} strength`} />
          </li>
        );
      })}
    </ul>
  );
}

const LEVEL_CHIP: Record<Level, "red" | "amber" | "green"> = { beginner: "red", intermediate: "amber", advanced: "green" };

/** Topic levels as compact chips: weak and strong ones by default, all on request. */
function TopicBadges({ s, twin }: { s: AppState; twin: Twin }) {
  const [all, setAll] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {LEVELS.map((l) => (
          <Chip key={l} tone={LEVEL_CHIP[l]}>
            {l}
          </Chip>
        ))}
        <button type="button" onClick={() => setAll(!all)} className="btn btn-sm ml-auto">
          {all ? "Only weak + strong" : "Show all"}
        </button>
      </div>
      {s.courses.map((c) => {
        const levels = c.topics.map((t) => ({ name: t.name, est: topicLevel(twin, c.id, t.name) }));
        const shown = all ? levels : levels.filter((x) => x.est.level !== "intermediate");
        return (
          <div key={c.id} className="flex flex-wrap items-center gap-1.5">
            <CourseChip course={c} />
            {shown.length === 0 ? (
              <span className="text-xs text-zinc-500">{levels.length ? `${levels.length} topics, all intermediate` : "no topics yet"}</span>
            ) : (
              shown.map((x) => (
                <Chip key={x.name} tone={LEVEL_CHIP[x.est.level]} title={`${x.est.level} · ${x.est.tag}: ${x.est.why}`} className="max-w-[14rem]">
                  {x.name}
                </Chip>
              ))
            )}
          </div>
        );
      })}
    </div>
  );
}

type TwinTab = "perks" | "topics" | "works" | "learned" | "update";

/** Everything below the hero, one tab at a time. */
function TwinTabs({ s, twin }: { s: AppState; twin: Twin }) {
  const [tab, setTab] = useState<TwinTab>("perks");
  return (
    <div className="space-y-3">
      <Tabs<TwinTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "perks", label: "Perks", icon: "shield" },
          { id: "topics", label: "Topic levels", icon: "book" },
          { id: "works", label: "What works", icon: "bulb" },
          { id: "learned", label: "What Ahead learned", icon: "check", count: twin.pending.length },
          { id: "update", label: "Update your twin", icon: "hourglass" },
        ]}
      />
      {tab === "perks" && (
        <Card>
          <Traits s={s} twin={twin} />
        </Card>
      )}
      {tab === "topics" && (
        <>
          <Card>
            <TopicBadges s={s} twin={twin} />
          </Card>
          <section className="space-y-3">
            {s.courses.map((c) => (
              <CourseCard key={c.id} course={c} twin={twin} defaultOpen={false} />
            ))}
          </section>
        </>
      )}
      {tab === "works" && (
        <>
          <WhatWorks twin={twin} />
          <SubjectProfiles s={s} twin={twin} />
        </>
      )}
      {tab === "learned" && <Timeline twin={twin} />}
      {tab === "update" && <UpdatePanel s={s} twin={twin} />}
    </div>
  );
}

// ---------------- small editors ----------------

const inputCls = "rounded border border-zinc-300 px-2 py-1 text-xs outline-none focus:border-zinc-500";
const saveCls = "rounded bg-zinc-900 px-2 py-1 text-xs text-white";

function EditNumber({ value, min, max, step = 1, suffix, onSave }: { value: number; min: number; max: number; step?: number; suffix?: string; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  const n = Number(v);
  const ok = v.trim() !== "" && Number.isFinite(n) && n >= min && n <= max;
  return (
    <form onSubmit={(e) => (e.preventDefault(), ok && onSave(n))} className="flex items-center gap-1.5">
      <input type="number" value={v} min={min} max={max} step={step} onChange={(e) => setV(e.target.value)} className={`${inputCls} w-24`} autoFocus />
      {suffix && <span className="text-xs text-zinc-500">{suffix}</span>}
      <button disabled={!ok} className={`${saveCls} disabled:opacity-40`}>
        Save
      </button>
    </form>
  );
}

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

function EditText({ value, placeholder, onSave }: { value: string; placeholder?: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <form onSubmit={(e) => (e.preventDefault(), onSave(v))} className="flex items-center gap-1.5">
      <input value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} className={`${inputCls} flex-1`} maxLength={300} autoFocus />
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
      <h2 className="font-pixel text-xs">What works for you, across all subjects</h2>
      <p className="mb-3 text-[11px] text-zinc-500">From your answers to the doubt chat&apos;s check questions in every subject: an approach &quot;landed&quot; when you got the check right after it. A subject&apos;s own results (below) win over these inside that subject.</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {STYLES.map((st) => {
          const verdict = sum.worked.includes(st) ? "worked" : sum.failed.includes(st) ? "failed" : null;
          const pinned = twin.approachPins[st];
          const tag: SourceTag = pinned ? "set by you" : twin.sources[`approaches.worked.${st}`] === "chat" || twin.sources[`approaches.failed.${st}`] === "chat" ? "inferred from chat" : (w[st] ?? 0) + (f[st] ?? 0) > 0 ? "learned from usage" : "default";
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
                <button onClick={() => setTwin((t) => editApproach(t, st, "worked"))} className={`rounded border px-1.5 ${pinned === "worked" ? "border-emerald-600 bg-emerald-600 text-white" : "border-zinc-300"}`}>
                  Works for me
                </button>
                <button onClick={() => setTwin((t) => editApproach(t, st, "failed"))} className={`rounded border px-1.5 ${pinned === "failed" ? "border-red-600 bg-red-600 text-white" : "border-zinc-300"}`}>
                  Doesn&apos;t
                </button>
                {pinned && (
                  <button onClick={() => setTwin((t) => editApproach(t, st, null))} className="text-zinc-500 underline">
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

// ---------------- timeline ----------------

function Timeline({ twin }: { twin: Twin }) {
  const items = [...twin.history].reverse();
  return (
    <Card>
      <h2 className="font-pixel text-xs">What Ahead has learned</h2>
      <p className="mb-3 text-[11px] text-zinc-500">After each doubt-chat session the Twin Curator proposes updates, quoting what you said. Nothing changes until you accept.</p>
      {twin.pending.length > 0 && (
        <Link href={`/course/${twin.pending[0]!.courseId}`} className="mb-3 block rounded-md bg-indigo-50 px-2 py-1.5 text-xs text-indigo-800 hover:bg-indigo-100">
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
                <span className="rounded bg-zinc-100 px-1.5 text-zinc-600" title="Only this subject's profile was changed">{(e.courseId === "ppl" ? "POPL" : e.courseId).toUpperCase()}</span>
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

// ---------------- courses ----------------

function CourseCard({ course, twin, defaultOpen }: { course: Course; twin: Twin; defaultOpen: boolean }) {
  const tc = twinCourse(twin, course.id);
  const p = coursePercent(tc);
  const names = course.topics.map((t) => t.name);
  const levels = names.map((n) => topicLevel(twin, course.id, n));
  const mix = LEVELS.map((l) => [l, levels.filter((x) => x.level === l).length] as const);
  return (
    <details open={defaultOpen} className="group card-chunky">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 px-5 py-3">
        <CourseChip course={course} />
        <span className="font-medium">{course.title}</span>
        <span className="text-xs text-zinc-500">{p != null ? `${p}% so far` : "no grades yet"}</span>
        {tc?.targetGrade && <span className="text-xs text-zinc-500">· target {tc.targetGrade}</span>}
        <span className="ml-auto flex gap-1">
          {mix.map(([l, n]) => (n ? <Badge key={l} tone={LEVEL_TONE[l]}>{`${n} ${l}`}</Badge> : null))}
        </span>
        <span className="text-zinc-400 transition group-open:rotate-90">▸</span>
      </summary>
      <div className="grid gap-5 border-t border-zinc-100 px-5 py-4 md:grid-cols-[260px_1fr]">
        <CourseFacts course={course} tc={tc} twin={twin} />
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Topic levels</h3>
          <ul className="divide-y divide-zinc-100">
            {names.map((n, i) => (
              <TopicRow key={n} courseId={course.id} topic={n} est={levels[i]!} />
            ))}
          </ul>
        </div>
      </div>
    </details>
  );
}

function TopicRow({ courseId, topic, est }: { courseId: string; topic: string; est: ReturnType<typeof topicLevel> }) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-zinc-900">{topic}</div>
        <div className="text-[11px] text-zinc-500">{est.why}</div>
      </div>
      <Tag tag={est.tag} />
      <select
        value={est.level}
        onChange={(e) => setTwin((t) => editTopicLevel(t, courseId, topic, e.target.value as Level))}
        className={`rounded-md border-0 px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${est.level === "beginner" ? "bg-red-50 text-red-700 ring-red-200" : est.level === "intermediate" ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-emerald-50 text-emerald-700 ring-emerald-200"}`}
        title="Change your level on this topic"
      >
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
      {est.tag === "set by you" ? (
        <button onClick={() => setTwin((t) => editTopicLevel(t, courseId, topic, null))} className="text-[11px] text-zinc-500 underline" title="Go back to Ahead's estimate">
          reset
        </button>
      ) : (
        <span className="w-[30px]" />
      )}
    </li>
  );
}

function CourseFacts({ course, tc, twin }: { course: Course; tc: TwinCourse | undefined; twin: Twin }) {
  const cid = course.id;
  const tagOf = (k: string) => (twin.edited[`academics.courses.${cid}.${k}`] ? "set by you" : sourceTag(twin, "academics.courses"));
  return (
    <div className="space-y-3 text-sm">
      <div>
        <div className="mb-1 flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Grades</h3>
          <Tag tag={tagOf("grades")} />
        </div>
        <GradesEditor courseId={cid} grades={tc?.grades ?? []} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-zinc-500">Target</span>
        <select value={tc?.targetGrade ?? ""} onChange={(e) => setTwin((t) => editCourse(t, cid, "targetGrade", (e.target.value || null) as TwinCourse["targetGrade"]))} className={inputCls}>
          <option value="">–</option>
          {GRADES.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <span className="text-zinc-500">Confidence</span>
        <select value={tc?.confidence ?? ""} onChange={(e) => setTwin((t) => editCourse(t, cid, "confidence", e.target.value ? Number(e.target.value) : null))} className={inputCls}>
          <option value="">–</option>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}/5
            </option>
          ))}
        </select>
      </div>
      <TopicChips label="Weak topics" tone="red" list={tc?.weakTopics ?? []} options={course.topics.map((t) => t.name)} tag={tagOf("weakTopics")} onSave={(v) => setTwin((t) => editCourse(t, cid, "weakTopics", v))} />
      <TopicChips label="Strong topics" tone="green" list={tc?.strongTopics ?? []} options={course.topics.map((t) => t.name)} tag={tagOf("strongTopics")} onSave={(v) => setTwin((t) => editCourse(t, cid, "strongTopics", v))} />
    </div>
  );
}

function TopicChips({ label, tone, list, options, tag, onSave }: { label: string; tone: "red" | "green"; list: string[]; options: string[]; tag: SourceTag; onSave: (v: string[]) => void }) {
  const left = options.filter((o) => !list.includes(o));
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</h3>
        <Tag tag={tag} />
      </div>
      <div className="flex flex-wrap gap-1">
        {list.map((x) => (
          <span key={x} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${tone === "red" ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
            {x}
            <button onClick={() => onSave(list.filter((y) => y !== x))} className="opacity-60 hover:opacity-100" title="Remove">
              ×
            </button>
          </span>
        ))}
        {left.length > 0 && (
          <select value="" onChange={(e) => e.target.value && onSave([...list, e.target.value])} className="rounded-full border border-dashed border-zinc-300 bg-transparent px-2 py-0.5 text-[11px] text-zinc-500">
            <option value="">+ add</option>
            {left.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

function GradesEditor({ courseId, grades }: { courseId: string; grades: GradeEntry[] }) {
  const [rows, setRows] = useState<{ component: string; score: string; outOf: string }[] | null>(null);
  if (!rows) {
    return (
      <div className="text-xs">
        {grades.length === 0 ? (
          <p className="text-zinc-500">No grades entered.</p>
        ) : (
          <table className="w-full">
            <tbody>
              {grades.map((g, i) => (
                <tr key={i}>
                  <td className="py-0.5 text-zinc-600">{g.component}</td>
                  <td className="py-0.5 text-right tabular-nums">
                    {g.score}/{g.outOf}
                  </td>
                  <td className="py-0.5 pl-2 text-right text-zinc-400 tabular-nums">{Math.round((g.score / g.outOf) * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button onClick={() => setRows(grades.map((g) => ({ component: g.component, score: String(g.score), outOf: String(g.outOf) })))} className="mt-1 text-[11px] text-indigo-600 hover:underline">
          {grades.length ? "Edit grades" : "Add grades"}
        </button>
      </div>
    );
  }
  const valid = rows.filter((r) => r.component.trim() && Number(r.outOf) > 0 && Number(r.score) >= 0 && Number(r.score) <= Number(r.outOf));
  return (
    <div className="space-y-1 text-xs">
      {rows.map((r, i) => (
        <div key={i} className="flex gap-1">
          <input value={r.component} placeholder="Midsem" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, component: e.target.value } : x)))} className={`${inputCls} w-24 flex-1`} />
          <input value={r.score} type="number" placeholder="score" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, score: e.target.value } : x)))} className={`${inputCls} w-14`} />
          <span className="self-center text-zinc-400">/</span>
          <input value={r.outOf} type="number" placeholder="out of" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, outOf: e.target.value } : x)))} className={`${inputCls} w-14`} />
          <button onClick={() => setRows(rows.filter((_, j) => j !== i))} className="px-1 text-zinc-400 hover:text-red-600" title="Remove">
            ×
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <button onClick={() => setRows([...rows, { component: "", score: "", outOf: "" }])} className="text-[11px] text-indigo-600 hover:underline">
          + row
        </button>
        <button
          onClick={() => {
            setTwin((t) => editCourse(t, courseId, "grades", valid.map((r) => ({ component: r.component.trim(), score: Number(r.score), outOf: Number(r.outOf) }))));
            setRows(null);
          }}
          className={saveCls}
        >
          Save {valid.length} grade{valid.length === 1 ? "" : "s"}
        </button>
        <button onClick={() => setRows(null)} className="text-[11px] text-zinc-500">
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------------- onboarding / update panel ----------------

interface Change {
  key: string;
  label: string;
  from: string;
  to: string;
  quote: string;
  /** Why it can't be applied (the student set this field on this page). */
  blocked: string | null;
  apply: (t: Twin) => Twin;
}

/** Turn the parser's output into a reviewable list of changes against the current twin. */
function diffSituation(twin: Twin, p: ParsedSituation, courses: Course[]): Change[] {
  const out: Change[] = [];
  const inferred = (t: Twin, path: string, quote: string): Pick<Twin, "sources" | "reasons" | "updatedAt"> => ({
    sources: { ...t.sources, [path]: "inferred" },
    reasons: quote ? { ...t.reasons, [path]: `You wrote: "${quote}"` } : t.reasons,
    updatedAt: new Date().toISOString(),
  });
  const lock = (path: string) => (twin.edited[path] ? "You set this yourself, so it's kept." : null);
  function field<S extends "behaviour" | "learning" | "goals" | "context" | "academics", K extends string>(section: S, key: K, label: string, cur: unknown, next: unknown, quote: string, show = (v: unknown) => String(v ?? "–")) {
    if (next == null || (Array.isArray(next) && !next.length) || JSON.stringify(cur) === JSON.stringify(next)) return;
    const path = `${section}.${key}`;
    out.push({ key: path, label, from: show(cur), to: show(next), quote, blocked: lock(path), apply: (t) => ({ ...t, [section]: { ...t[section], [key]: next }, ...inferred(t, path, quote) }) });
  }
  field("context", "weekOfSemester", "Week of semester", twin.context.weekOfSemester, p.weekOfSemester.value, p.weekOfSemester.quote);
  field("academics", "cgpa", "CGPA", twin.academics.cgpa, p.cgpa.value, p.cgpa.quote);
  field("academics", "targetCgpa", "Target CGPA", twin.academics.targetCgpa, p.targetCgpa.value, p.targetCgpa.quote);
  field("goals", "primary", "Goal", twin.goals.primary, p.goal.value, p.goal.quote, (v) => GOAL_LABEL[v as Twin["goals"]["primary"]] ?? "–");
  field("goals", "hoursPerWeek", "Hours per week", twin.goals.hoursPerWeek, p.hoursPerWeek.value, p.hoursPerWeek.quote);
  const cons = p.constraints.map((c) => c.value);
  if (cons.length) field("goals", "constraints", "Constraints", twin.goals.constraints, [...new Set([...twin.goals.constraints, ...cons])], p.constraints.map((c) => c.quote).filter(Boolean).join(" … "), (v) => (v as string[]).join("; ") || "none");
  field("behaviour", "eveOfDeadline", "Works on the eve of deadlines", twin.behaviour.eveOfDeadline, p.eveOfDeadline.value, p.eveOfDeadline.quote, (v) => (v ? "yes" : "no"));
  field("behaviour", "preferredStudyTime", "Best time to study", twin.behaviour.preferredStudyTime, p.preferredStudyTime.value, p.preferredStudyTime.quote);
  field("behaviour", "sessionLengthMin", "Focused session (min)", twin.behaviour.sessionLengthMin, p.sessionLengthMin.value, p.sessionLengthMin.quote);
  field("learning", "styles", "Explain it with", twin.learning.styles, p.styles.value.length ? p.styles.value : null, p.styles.quote, (v) => (v as ExplanationStyle[]).map((x) => STYLE_LABEL[x]).join(", "));
  field("learning", "mathComfort", "Comfort with maths", twin.learning.mathComfort, p.mathComfort.value, p.mathComfort.quote, (v) => `${v}/5`);

  for (const c of p.courses) {
    const course = courses.find((x) => x.id === c.courseId);
    if (!course) continue;
    const tc = twinCourse(twin, c.courseId);
    const short = course.short ?? course.title;
    const cpath = (k: string) => `academics.courses.${c.courseId}.${k}`;
    const setCourse = (t: Twin, fn: (x: TwinCourse) => TwinCourse): Twin => {
      const has = !!twinCourse(t, c.courseId);
      const courses2 = has ? t.academics.courses.map((x) => (x.courseId === c.courseId ? fn(x) : x)) : [...t.academics.courses, fn(blankCourse(c.courseId))];
      return { ...t, academics: { ...t.academics, courses: courses2 } };
    };
    for (const [list, other, word] of [["weakTopics", "strongTopics", "weak"], ["strongTopics", "weakTopics", "strong"]] as const) {
      for (const x of c[list]) {
        if (tc?.[list].includes(x.topic)) continue;
        const item = `${cpath(list)}.${x.topic}`;
        out.push({
          key: item,
          label: `${short}: ${word} topic`,
          from: tc?.[other].includes(x.topic) ? `listed as ${word === "weak" ? "strong" : "weak"}` : "–",
          to: x.topic,
          quote: x.quote,
          blocked: twin.edited[cpath(list)] || twin.edited[cpath(other)] ? "You edited this course's topic lists, so they're kept." : null,
          apply: (t) => {
            const n = setCourse(t, (y) => ({ ...y, [list]: [...y[list], x.topic], [other]: y[other].filter((z) => z !== x.topic) }));
            return { ...n, ...inferred(t, item, x.quote) };
          },
        });
      }
    }
    if (c.targetGrade.value && c.targetGrade.value !== tc?.targetGrade) {
      const v = c.targetGrade.value;
      out.push({ key: cpath("targetGrade"), label: `${short}: target grade`, from: tc?.targetGrade ?? "–", to: v, quote: c.targetGrade.quote, blocked: lock(cpath("targetGrade")), apply: (t) => ({ ...setCourse(t, (y) => ({ ...y, targetGrade: v })), ...inferred(t, cpath("targetGrade"), c.targetGrade.quote) }) });
    }
    if (c.confidence.value && c.confidence.value !== tc?.confidence) {
      const v = c.confidence.value;
      out.push({ key: cpath("confidence"), label: `${short}: confidence`, from: tc?.confidence ? `${tc.confidence}/5` : "–", to: `${v}/5`, quote: c.confidence.quote, blocked: lock(cpath("confidence")), apply: (t) => ({ ...setCourse(t, (y) => ({ ...y, confidence: v })), ...inferred(t, cpath("confidence"), c.confidence.quote) }) });
    }
  }
  return out;
}

function UpdatePanel({ s, twin }: { s: AppState; twin: Twin }) {
  const [tab, setTab] = useState<"situation" | "grades">("situation");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<string | null>(null);

  async function read() {
    setErr(null);
    setDone(null);
    setBusy("Reading what you wrote…");
    try {
      const res = await postWithStatus<{ parsed: ParsedSituation }>(
        "/api/onboard",
        { headers: { "content-type": "application/json" }, body: JSON.stringify({ situation: text, courses: s.courses.map((c) => ({ id: c.id, title: c.title, topics: c.topics.map((t) => t.name) })) }) },
        setBusy,
      );
      const list = diffSituation(getState().twin ?? twin, res.parsed, s.courses);
      setChanges(list);
      setPicked(new Set(list.filter((c) => !c.blocked).map((c) => c.key)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't read that.");
    } finally {
      setBusy(null);
    }
  }

  function apply() {
    if (!changes) return;
    const chosen = changes.filter((c) => picked.has(c.key) && !c.blocked);
    setTwin((t) => {
      let n = chosen.reduce((acc, c) => c.apply(acc), t);
      n = { ...n, context: { ...n.context, situation: text.trim() } };
      return n;
    });
    setDone(`Updated ${chosen.length} thing${chosen.length === 1 ? "" : "s"} in your twin.`);
    setChanges(null);
    setText("");
  }

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="font-pixel text-xs">Update your twin</h2>
        <p className="text-[11px] text-zinc-500">Any time in the semester: new grades, a rough week, a change of plan.</p>
      </div>
      <div className="flex gap-1 text-xs">
        {(["situation", "grades"] as const).map((x) => (
          <button key={x} onClick={() => setTab(x)} className={`rounded-md px-2.5 py-1 ${tab === x ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}>
            {x === "situation" ? "Describe your situation" : "Grades & CGPA"}
          </button>
        ))}
      </div>

      {tab === "grades" ? (
        <div className="space-y-3">
          <div className="flex gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              CGPA
              <input type="number" step={0.01} min={0} max={10} defaultValue={twin.academics.cgpa ?? ""} onBlur={(e) => e.target.value && Number(e.target.value) !== twin.academics.cgpa && setTwin((t) => editTrait(t, "academics", "cgpa", Number(e.target.value)))} className={`${inputCls} w-16`} />
            </label>
            <label className="flex items-center gap-1.5">
              Target
              <input type="number" step={0.01} min={0} max={10} defaultValue={twin.academics.targetCgpa ?? ""} onBlur={(e) => e.target.value && Number(e.target.value) !== twin.academics.targetCgpa && setTwin((t) => editTrait(t, "academics", "targetCgpa", Number(e.target.value)))} className={`${inputCls} w-16`} />
            </label>
          </div>
          {s.courses.map((c) => (
            <div key={c.id}>
              <div className="mb-1 flex items-center gap-2">
                <CourseChip course={c} />
                <span className="text-xs text-zinc-500">{c.title}</span>
              </div>
              <GradesEditor courseId={c.id} grades={twinCourse(twin, c.id)?.grades ?? []} />
            </div>
          ))}
          <p className="text-[11px] text-zinc-500">Grades stay in your browser. They set a starting level (beginner below 55%, else intermediate); &quot;advanced&quot; needs evidence on the topic itself.</p>
        </div>
      ) : changes ? (
        <div className="space-y-2">
          <p className="text-xs text-zinc-600">{changes.length ? "Here's what Ahead read. Untick anything that's wrong." : "Nothing new to update from that."}</p>
          <ul className="space-y-1.5">
            {changes.map((c) => (
              <li key={c.key} className={`rounded-md border px-2 py-1.5 text-xs ${c.blocked ? "border-zinc-200 bg-zinc-50 text-zinc-400" : "border-violet-200 bg-violet-50/50"}`}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" disabled={!!c.blocked} checked={picked.has(c.key) && !c.blocked} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(c.key); else n.delete(c.key); return n; })} className="mt-0.5" />
                  <span className="min-w-0">
                    <span className="font-medium">{c.label}:</span> <span className="text-zinc-500 line-through decoration-zinc-300">{c.from}</span> → <span className="font-medium text-zinc-900">{c.to}</span>
                    {c.quote && <span className="block italic text-zinc-500">“{c.quote}”</span>}
                    {c.blocked && <span className="block">{c.blocked}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button onClick={apply} disabled={!changes.length} className={`${saveCls} disabled:opacity-40`}>
              Apply {[...picked].filter((k) => changes.some((c) => c.key === k && !c.blocked)).length}
            </button>
            <button onClick={() => setChanges(null)} className="text-xs text-zinc-500">
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            maxLength={2000}
            placeholder="e.g. Week 12. Got 11/20 in the TOC quiz, the pumping lemma still makes no sense. I've started a part-time job on Tue/Thu evenings. I work best late at night and like examples more than definitions."
            className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-500"
          />
          <div className="flex items-center gap-2">
            <button onClick={() => void read()} disabled={!!busy || text.trim().length < 10} className={`${saveCls} disabled:opacity-40`}>
              Read it
            </button>
            {busy && <span className="animate-pulse text-xs text-zinc-500">{busy}</span>}
            {err && <span className="text-xs text-red-600">{err}</span>}
            {done && <span className="text-xs text-emerald-700">{done}</span>}
          </div>
          {twin.context.situation && (
            <details className="text-[11px] text-zinc-500">
              <summary className="cursor-pointer">What you wrote last time</summary>
              <p className="mt-1 italic">“{twin.context.situation}”</p>
            </details>
          )}
          <p className="text-[11px] text-zinc-500">Ahead&apos;s AI reads this and suggests changes with the words it read them from. Nothing changes until you apply, and fields you set yourself are never touched.</p>
        </div>
      )}
    </Card>
  );
}

// ---------------- per-subject profiles ----------------

const DEPTHS = ["short", "detailed"] as const;

/** One card per subject, side by side: the subject's overrides of the global defaults + what was learned there. */
function SubjectProfiles({ s, twin }: { s: AppState; twin: Twin }) {
  const subjects = Object.keys(MATERIAL)
    .map((id) => s.courses.find((c) => c.id === id))
    .filter((c): c is Course => !!c);
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-pixel text-sm text-gold [text-shadow:2px_2px_0_#000]">Your twin, per subject</h2>
        <p className="text-xs text-zinc-500">
          Each subject keeps its own strength, explanation style, what worked, recurring confusions and notes coverage. Anything not set falls back to your global defaults above (marked &quot;default&quot;). The Twin Curator only updates the subject a chat was about.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {subjects.map((c) => (
          <SubjectProfileCard key={c.id} course={c} twin={twin} />
        ))}
      </div>
    </section>
  );
}

function SubjectProfileCard({ course, twin }: { course: Course; twin: Twin }) {
  const cid = course.id;
  const [editStyles, setEditStyles] = useState(false);
  const st = subjectStrength(twin, cid);
  const pr = subjectProfile(twin, cid);
  const L = effectiveLearning(twin, cid);
  const a = approachSummary(twin, cid);
  const m = materialFor(cid);
  const notes = notesCoverage(m, "Your");
  const topicNames = m?.meta.topics.length ? m.meta.topics.map((t) => t.name) : course.topics.map((t) => t.name);
  const levels = topicNames.map((n) => topicLevel(twin, cid, n).level);
  const count = (l: Level) => levels.filter((x) => x === l).length;
  const pathTag = (k: string) => (L.fromSubject.includes(k as never) ? <Tag tag={sourceTag(twin, profilePath(cid, k))} /> : <Tag tag="default" />);
  const chats = Object.values(pr.approaches.worked).reduce((x, n) => x + (n ?? 0), 0) + Object.values(pr.approaches.failed).reduce((x, n) => x + (n ?? 0), 0);
  const row = "flex flex-wrap items-center gap-1.5";
  const sel = "rounded border border-zinc-300 px-1 py-0.5 text-[11px]";
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <CourseChip course={course} />
        <Link href={`/course/${cid}`} className="truncate text-sm font-semibold hover:underline">
          {course.title}
        </Link>
      </div>

      <div className="space-y-1">
        <div className={row}>
          <span className="text-[11px] text-zinc-500">Strength</span>
          <Badge tone={STRENGTH_TONE[st.level]}>{st.level}</Badge>
          <Tag tag={st.tag} />
        </div>
        <p className="text-[11px] text-zinc-500">{st.why}</p>
        <select
          className={sel}
          value={pr.strength ?? ""}
          onChange={(e) => setTwin((t) => editSubjectProfile(t, cid, "strength", (e.target.value || null) as Strength | null))}
        >
          <option value="">from grades</option>
          {STRENGTHS.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <div className={row}>
          <span className="text-[11px] text-zinc-500">Explain with</span>
          <span className="text-xs font-medium text-zinc-900">{L.styles.map((x) => STYLE_LABEL[x]).join(", ")}</span>
          {pathTag("styles")}
        </div>
        {L.fromSubject.includes("styles") && twin.reasons[profilePath(cid, "styles")] && <p className="text-[11px] text-zinc-500">{twin.reasons[profilePath(cid, "styles")]}</p>}
        {editStyles ? (
          <EditMulti value={L.styles} options={[...STYLES]} labels={STYLE_LABEL} onSave={(v) => (setTwin((t) => editSubjectProfile(t, cid, "styles", v.length ? (v as ExplanationStyle[]) : null)), setEditStyles(false))} />
        ) : (
          <div className="flex gap-2 text-[11px]">
            <button onClick={() => setEditStyles(true)} className="text-indigo-600 hover:underline">
              Edit
            </button>
            {pr.styles && (
              <button onClick={() => setTwin((t) => editSubjectProfile(t, cid, "styles", null))} className="text-zinc-500 underline">
                use default
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className={row}>
            <span className="text-[11px] text-zinc-500">Length</span>
            {pathTag("depth")}
          </div>
          <select className={sel} value={pr.depth ?? ""} onChange={(e) => setTwin((t) => editSubjectProfile(t, cid, "depth", (e.target.value || null) as "short" | "detailed" | null))}>
            <option value="">default ({twin.learning.depth})</option>
            {DEPTHS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <div className={row}>
            <span className="text-[11px] text-zinc-500">Maths</span>
            {pathTag("mathComfort")}
          </div>
          <select className={sel} value={pr.mathComfort ?? ""} onChange={(e) => setTwin((t) => editSubjectProfile(t, cid, "mathComfort", e.target.value ? Number(e.target.value) : null))}>
            <option value="">default ({twin.learning.mathComfort}/5)</option>
            {[1, 2, 3, 4, 5].map((x) => (
              <option key={x} value={x}>
                {x}/5
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-1">
        <span className="text-[11px] text-zinc-500">What worked here {chats ? `(${chats} checks in this subject)` : "(no chats in this subject yet)"}</span>
        <div className="flex flex-wrap gap-1">
          {a.worked.map((x) => (
            <button
              key={x}
              title={a.fromSubject.includes(x) ? "From this subject's chats. Click: \"doesn't work here\"" : "Your global setting (no chats in this subject). Click: \"doesn't work here\""}
              onClick={() => setTwin((t) => editSubjectApproach(t, cid, x, "failed"))}
              className={`rounded-full px-2 py-0.5 text-[11px] ${a.fromSubject.includes(x) ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" : "bg-zinc-50 text-zinc-500 ring-1 ring-zinc-200"}`}
            >
              ✓ {STYLE_LABEL[x]}
            </button>
          ))}
          {a.failed.map((x) => (
            <button
              key={x}
              title={a.fromSubject.includes(x) ? "From this subject's chats. Click: \"works here\"" : "Your global setting (no chats in this subject). Click: \"works here\""}
              onClick={() => setTwin((t) => editSubjectApproach(t, cid, x, "worked"))}
              className={`rounded-full px-2 py-0.5 text-[11px] ${a.fromSubject.includes(x) ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "bg-zinc-50 text-zinc-500 ring-1 ring-zinc-200"}`}
            >
              ✗ {STYLE_LABEL[x]}
            </button>
          ))}
          {!a.worked.length && !a.failed.length && <span className="text-[11px] text-zinc-400">nothing yet</span>}
        </div>
      </div>

      <div className="space-y-0.5">
        <span className="text-[11px] text-zinc-500">Keeps coming back to</span>
        <p className="text-xs text-zinc-800">{pr.recurringConfusions.join("; ") || <span className="text-zinc-400">nothing yet</span>}</p>
      </div>

      <div className="space-y-0.5">
        <span className="text-[11px] text-zinc-500">Topic levels ({topicNames.length} topics{m?.meta.topics.length ? "" : ", from the handout"})</span>
        <div className="flex flex-wrap gap-1 text-[11px]">
          <Badge tone="red">{count("beginner")} beginner</Badge>
          <Badge tone="amber">{count("intermediate")} intermediate</Badge>
          <Badge tone="green">{count("advanced")} advanced</Badge>
        </div>
      </div>

      <div className="space-y-0.5">
        <div className={row}>
          <span className="text-[11px] text-zinc-500">Notes quality</span>
          {notes.quality && <Badge tone={notes.quality === "good" ? "green" : notes.quality === "partial" ? "amber" : "red"}>{notes.quality}</Badge>}
          <span title="Measured: share of this subject's topics that your own notes were tagged with at ingest.">
            <Tag tag="learned from usage" />
          </span>
        </div>
        <p className="text-xs text-zinc-700">{notes.line}</p>
      </div>
    </Card>
  );
}
