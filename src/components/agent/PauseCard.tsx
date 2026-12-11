"use client";

// What the agents are waiting for: a question, "Proceed", which source to follow, or the student's approval
// (Approve / Edit / Reject) of a plan, web results or an export.

import { useState } from "react";
import { EXPORT_FORMATS, type Choice, type Evidence, type ExportFormat, type Pause, type Reply } from "@/lib/agents/types";
import { DiffLines, TaskRow } from "./SidePanels";

type PauseOf<K extends Pause["kind"]> = Extract<Pause, { kind: K }>;
type OnReply = (reply: Reply) => void;

const TITLE: Record<Pause["kind"], string> = {
  clarify: "One question first",
  plan: "Approve the plan?",
  web: "Use these web results?",
  conflict: "Your sources contradict each other",
  export: "Export your notes?",
  proceed: "Ready for the next step?",
};

/** Mount with a new `key` for every pause: the forms keep their own state. */
export function PauseCard({ pause, evidence, onReply }: { pause: Pause; evidence: Evidence[]; onReply: OnReply }) {
  return (
    <section aria-label={TITLE[pause.kind]} className="panel space-y-3 border-gold! p-3 text-sm">
      <h2 className="font-pixel text-xs">{pause.kind === "plan" && pause.diff ? "Approve the revised plan?" : TITLE[pause.kind]}</h2>
      {pause.kind === "clarify" && <Clarify pause={pause} onReply={onReply} />}
      {pause.kind === "plan" && <PlanApproval pause={pause} onReply={onReply} />}
      {pause.kind === "web" && <WebApproval pause={pause} onReply={onReply} />}
      {pause.kind === "conflict" && <ConflictChoice pause={pause} evidence={evidence} onReply={onReply} />}
      {pause.kind === "export" && <ExportApproval pause={pause} onReply={onReply} />}
      {pause.kind === "proceed" && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => onReply({ action: "approve" })} className="btn btn-go">
            Proceed
          </button>
          <span className="text-zinc-600">{pause.next && `Next: ${pause.next}. `}Or ask about this section, have a claim checked, or change the goal, below.</span>
        </div>
      )}
    </section>
  );
}

/** Approve / Edit / Reject. Editing shows `children` and a feedback box; rejecting asks for an optional reason. */
function Decide({
  children,
  feedback,
  onApprove,
  onEdit,
  onReject,
}: {
  children?: React.ReactNode;
  /** Placeholder of the feedback box while editing; none = the controls in `children` say it all. */
  feedback?: string;
  onApprove: () => void;
  onEdit: (text: string) => void;
  onReject: (text: string) => void;
}) {
  const [mode, setMode] = useState<"edit" | "reject" | null>(null);
  const [text, setText] = useState("");
  if (!mode) {
    return (
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onApprove} className="btn btn-go">
          Approve
        </button>
        <button type="button" onClick={() => setMode("edit")} className="btn">
          Edit
        </button>
        <button type="button" onClick={() => setMode("reject")} className="btn">
          Reject
        </button>
      </div>
    );
  }
  const placeholder = mode === "reject" ? "Why? (optional: the Planner takes it into account)" : feedback;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        (mode === "edit" ? onEdit : onReject)(text.trim());
      }}
      className="space-y-2"
    >
      {mode === "edit" && children}
      {placeholder && <textarea aria-label={mode === "reject" ? "Reason" : "Your changes"} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} placeholder={placeholder} className="w-full px-2 py-1.5 text-sm" />}
      <div className="flex flex-wrap gap-2">
        <button className={`btn ${mode === "edit" ? "btn-go" : "btn-gold"}`}>{mode === "edit" ? "Apply my changes" : "Reject"}</button>
        <button type="button" onClick={() => setMode(null)} className="btn">
          Back
        </button>
      </div>
    </form>
  );
}

const toggled = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

function Clarify({ pause, onReply }: { pause: PauseOf<"clarify">; onReply: OnReply }) {
  return (
    <div className="space-y-2">
      <p>{pause.question}</p>
      <div className="flex flex-wrap gap-2">
        {pause.options.map((o) => (
          <button key={o} type="button" onClick={() => onReply({ action: "message", text: o })} className="btn btn-sm">
            {o}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-600">Or answer in your own words below.</p>
    </div>
  );
}

function PlanApproval({ pause: { plan, diff }, onReply }: { pause: PauseOf<"plan">; onReply: OnReply }) {
  const [removed, setRemoved] = useState<string[]>([]);
  const open = plan.tasks.filter((t) => t.status === "pending");
  return (
    <div className="space-y-3">
      <p>{plan.reason}</p>
      {diff && <DiffLines diff={diff} />}
      <ol className="max-h-64 space-y-2 overflow-y-auto">
        {open.map((t) => (
          <li key={t.id} className="border-l-4 border-black pl-2">
            <TaskRow task={t} />
          </li>
        ))}
      </ol>
      <Decide
        feedback="What should change? e.g. add a worked memory example, export as Markdown"
        onApprove={() => onReply({ action: "approve" })}
        onEdit={(text) => onReply({ action: "edit", removeTasks: removed, text })}
        onReject={(text) => onReply({ action: "reject", text })}
      >
        <fieldset className="space-y-1">
          <legend className="text-xs text-zinc-600">Untick what you don&apos;t want. Without further feedback, the plan starts as edited.</legend>
          {open.map((t) => (
            <label key={t.id} className="flex items-start gap-2">
              <input type="checkbox" checked={!removed.includes(t.id)} onChange={() => setRemoved(toggled(removed, t.id))} className="mt-1" />
              {t.title}
            </label>
          ))}
        </fieldset>
      </Decide>
    </div>
  );
}

function WebApproval({ pause, onReply }: { pause: PauseOf<"web">; onReply: OnReply }) {
  const [keep, setKeep] = useState(() => pause.results.map((_, i) => i));
  return (
    <div className="space-y-3">
      <p>
        The course material doesn&apos;t settle this: <strong>{pause.claim}</strong>
      </p>
      <p className="text-xs text-zinc-600">
        The Web Validator searched for “{pause.query}” with the MCP tool {pause.tool}. Nothing is used unless you approve it.
      </p>
      <ul className="max-h-64 space-y-2 overflow-y-auto">
        {pause.results.map((r) => (
          <li key={r.url} className="border-l-4 border-black pl-2 text-xs">
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline [overflow-wrap:anywhere]">
              {r.title}
            </a>{" "}
            <span className="text-zinc-600">{new URL(r.url).hostname}</span>
            <p>{r.snippet}</p>
          </li>
        ))}
      </ul>
      <Decide feedback="Anything the Web Validator should know? (optional)" onApprove={() => onReply({ action: "approve" })} onEdit={(text) => onReply({ action: "edit", keep, text })} onReject={(text) => onReply({ action: "reject", text })}>
        <fieldset className="space-y-1">
          <legend className="text-xs text-zinc-600">Keep only the results you trust.</legend>
          {pause.results.map((r, i) => (
            <label key={r.url} className="flex items-start gap-2">
              <input type="checkbox" checked={keep.includes(i)} onChange={() => setKeep(toggled(keep, i))} className="mt-1" />
              {r.title}
            </label>
          ))}
        </fieldset>
      </Decide>
    </div>
  );
}

/** One choice per contradiction. It decides what the lesson teaches. */
function ConflictChoice({ pause: { conflicts }, evidence, onReply }: { pause: PauseOf<"conflict">; evidence: Evidence[]; onReply: OnReply }) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const label = (n: number) => evidence.find((e) => e.n === n)?.label ?? "Source";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onReply({ action: "choose", choices });
      }}
      className="space-y-3"
    >
      {conflicts.map((c) => (
        <fieldset key={c.id} className="space-y-1 border-l-4 border-black pl-2">
          <legend className="font-semibold">{c.topic}</legend>
          {(
            [
              ["a", `Follow [${c.a}] ${label(c.a)}: “${c.aClaim}”`],
              ["b", `Follow [${c.b}] ${label(c.b)}: “${c.bClaim}”`],
              ["both", "Show both sides"],
              ["web", "Check it on the web first"],
            ] as const
          ).map(([choice, text]) => (
            <label key={choice} className="flex items-start gap-2">
              <input type="radio" name={c.id} checked={choices[c.id] === choice} onChange={() => setChoices({ ...choices, [c.id]: choice })} className="mt-1" />
              {text}
            </label>
          ))}
        </fieldset>
      ))}
      <button disabled={conflicts.some((c) => !choices[c.id])} className="btn btn-go disabled:opacity-40">
        Follow my choice
      </button>
    </form>
  );
}

function ExportApproval({ pause, onReply }: { pause: PauseOf<"export">; onReply: OnReply }) {
  const [title, setTitle] = useState(pause.title);
  const [format, setFormat] = useState<ExportFormat>(pause.format);
  return (
    <div className="space-y-3">
      <p>
        The Tutor wants to save this session&apos;s notes as <strong>“{pause.title}”</strong> ({pause.format === "both" ? "PDF and Markdown" : pause.format}).
      </p>
      <Decide onApprove={() => onReply({ action: "approve" })} onEdit={() => onReply({ action: "edit", title, format })} onReject={(text) => onReply({ action: "reject", text })}>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="min-w-0 flex-1 px-2 py-1.5 text-sm" />
          <select aria-label="Format" value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)} className="px-2 py-1 text-sm">
            {EXPORT_FORMATS.map((f) => (
              <option key={f} value={f}>
                {f === "both" ? "PDF and Markdown" : f === "pdf" ? "PDF" : "Markdown"}
              </option>
            ))}
          </select>
        </div>
      </Decide>
    </div>
  );
}
