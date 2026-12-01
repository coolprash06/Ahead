"use client";

// Handout upload (feature 2.1): PDF -> AI extraction -> student review -> plan.
// Every extracted row shows the handout line it came from; rows whose numbers
// don't appear in that line are flagged; TBA dates stay TBA.

import Link from "next/link";
import { useState } from "react";
import type { HandoutExtraction } from "@/lib/ai/handout";
import { estimateHours } from "@/lib/breakdown";
import { formatShort } from "@/lib/dates";
import {
  assessmentIdFor,
  courseIdFor,
  draftWarnings,
  importHandout,
  isBuildKind,
  rowIssues,
  toDraft,
  type DraftComponent,
  type HandoutDraft,
} from "@/lib/importHandout";
import { postWithStatus } from "@/lib/statusStream";
import { update, useAppState } from "@/lib/store";
import { COMPONENT_KINDS, type AssessmentKind, type PlanStep } from "@/lib/types";
// Cached results for the placeholder sample handout, so the demo works offline.
import sampleExtraction from "@/lib/sample-handout.json";
import sampleSteps from "@/lib/sample-steps.json";
import { Card, Loading } from "./ui";

type Phase =
  | { kind: "pick" }
  | { kind: "reading"; label: string }
  | { kind: "review"; draft: HandoutDraft; meta: string; sample: boolean }
  | { kind: "importing"; label: string }
  | { kind: "done"; summary: string[] };

const KIND_LABEL: Record<(typeof COMPONENT_KINDS)[number], string> = {
  assignment: "Assignment",
  project: "Project",
  lab: "Lab",
  quiz: "Quiz",
  tutorial: "Tutorial test",
  midsem: "Midsem",
  compre: "Compre",
  other: "Other (no prep)",
};

export function UploadView() {
  const s = useAppState();
  const [phase, setPhase] = useState<Phase>({ kind: "pick" });
  const [error, setError] = useState<string | null>(null);
  if (!s) return <Loading />;

  async function extract(file: Blob, name: string, sample: boolean) {
    setError(null);
    setPhase({ kind: "reading", label: `Reading ${name} and extracting the evaluation scheme…` });
    const t0 = performance.now();
    try {
      const form = new FormData();
      form.append("file", file, name);
      form.append("today", s!.today);
      // Status lines ("busy, retrying…") come from the server as they happen.
      const body = await postWithStatus<{ extraction: HandoutExtraction; model: string; source: string }>("/api/handout", { body: form }, (m) =>
        setPhase((p) => (p.kind === "reading" ? { kind: "reading", label: m } : p)),
      );
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      const how = body.source === "cache" ? "Live AI busy: showing the last saved extraction of this file" : `Extracted by ${body.model.replace(/^openai\//, "")} in ${secs}s${body.source === "fallback" ? " (today's AI quota is used up: backup model, check rows carefully)" : ""}`;
      setPhase({ kind: "review", draft: toDraft(body.extraction), meta: how, sample });
    } catch (e) {
      if (sample) {
        // Demo safety net: the sample has a cached extraction from the same pipeline.
        setPhase({ kind: "review", draft: toDraft(sampleExtraction as HandoutExtraction), meta: "Live AI unavailable: showing the cached extraction of this sample", sample });
      } else {
        setPhase({ kind: "pick" });
        setError(e instanceof Error ? e.message : "Extraction failed.");
      }
    }
  }

  async function trySample() {
    const res = await fetch("/sample-handout.pdf");
    await extract(await res.blob(), "sample-handout.pdf", true);
  }

  async function confirm(draft: HandoutDraft, mode: "fresh" | "add", sample: boolean) {
    const builds = draft.components
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.include && isBuildKind(c.kind) && (!c.date || c.date >= s!.today));
    let steps: Record<string, PlanStep[]> = {};
    if (builds.length) {
      setPhase({ kind: "importing", label: `Breaking ${builds.length} assignment${builds.length > 1 ? "s" : ""} into steps…` });
      try {
        const body = await postWithStatus<{ steps?: Record<string, PlanStep[]> }>(
          "/api/steps",
          {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              courseTitle: draft.courseTitle,
              items: builds.map(({ c, i }) => ({
                id: assessmentIdFor(draft, i),
                name: c.name,
                brief: c.brief,
                estHours: estimateHours(c.kind as AssessmentKind, Number(c.weightage) || 0),
              })),
            }),
          },
          (m) => setPhase((p) => (p.kind === "importing" ? { kind: "importing", label: m } : p)),
        );
        steps = body.steps ?? {};
      } catch {
        // Fall through: generic steps (or cached ones for the sample).
      }
      if (sample) steps = { ...(sampleSteps as Record<string, PlanStep[]>), ...steps };
    }

    let added = { assessments: 0, tasks: 0, replaced: false };
    update((x) => {
      const replaced = x.courses.some((c) => courseIdFor(c.code) === courseIdFor(draft.courseCode));
      const next = importHandout(x, draft, mode, steps);
      const cid = next.courses[next.courses.length - 1]!.id;
      const ids = new Set(next.assessments.filter((a) => a.courseId === cid).map((a) => a.id));
      added = { assessments: ids.size, tasks: next.tasks.filter((t) => ids.has(t.assessmentId) && t.plannedDate).length, replaced: replaced && mode === "add" };
      return next;
    });

    const tba = draft.components.filter((c) => c.include && c.kind !== "other" && !c.date);
    const aiSteps = Object.keys(steps).length;
    setPhase({
      kind: "done",
      summary: [
        `${draft.courseCode} ${draft.courseTitle} ${added.replaced ? "updated (replaced the earlier version of this course)" : "added"}: ${added.assessments} assessments, ${added.tasks} tasks scheduled.`,
        ...(aiSteps ? [`${aiSteps} assignment${aiSteps > 1 ? "s" : ""} broken into AI-generated steps.`] : []),
        ...(tba.length ? [`TBA, not planned yet: ${tba.map((c) => c.name).join(", ")}.`] : []),
        mode === "fresh" ? "Demo courses removed. This is now your own semester." : "",
      ].filter(Boolean),
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">Add a course from its handout</h1>
        <p className="text-sm text-zinc-500">
          Upload the course handout PDF. The AI reads the evaluation scheme (components, weightages, dates); you check it; your plan is rebuilt.
          Only the handout text is sent to the AI.
        </p>
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {phase.kind === "pick" && (
        <Card>
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-zinc-300 px-6 py-10 text-center hover:border-zinc-400 hover:bg-zinc-50">
            <span className="text-sm font-medium">Choose a handout PDF</span>
            <span className="text-xs text-zinc-500">BITS Part II handouts work best · max 4 MB</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void extract(f, f.name, false);
                e.target.value = "";
              }}
            />
          </label>
          <p className="mt-4 text-center text-sm text-zinc-500">
            No handout to hand?{" "}
            <button onClick={() => void trySample()} className="font-medium text-zinc-900 underline">
              Try the sample handout
            </button>{" "}
            (placeholder Compiler Construction course,{" "}
            <a href="/sample-handout.pdf" target="_blank" className="underline">
              view PDF
            </a>
            )
          </p>
        </Card>
      )}

      {(phase.kind === "reading" || phase.kind === "importing") && (
        <Card>
          <p className="animate-pulse text-sm text-zinc-600">{phase.label}</p>
        </Card>
      )}

      {phase.kind === "review" && (
        <Review
          initial={phase.draft}
          meta={phase.meta}
          isDemo={s.isDemo}
          today={s.today}
          onCancel={() => setPhase({ kind: "pick" })}
          onConfirm={(d, mode) => void confirm(d, mode, phase.sample)}
        />
      )}

      {phase.kind === "done" && (
        <Card>
          <h2 className="font-medium text-emerald-700">✓ Added to your plan</h2>
          <ul className="mt-2 space-y-1 text-sm text-zinc-700">
            {phase.summary.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <div className="mt-4 flex gap-3 text-sm">
            <Link href="/" className="rounded-md bg-zinc-900 px-3 py-1.5 text-white hover:bg-zinc-700">
              See today&apos;s plan and risks
            </Link>
            <button onClick={() => setPhase({ kind: "pick" })} className="rounded-md border border-zinc-300 px-3 py-1.5 hover:bg-zinc-100">
              Add another handout
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}

function Review({
  initial,
  meta,
  isDemo,
  today,
  onCancel,
  onConfirm,
}: {
  initial: HandoutDraft;
  meta: string;
  isDemo: boolean;
  today: string;
  onCancel: () => void;
  onConfirm: (d: HandoutDraft, mode: "fresh" | "add") => void;
}) {
  const [d, setD] = useState(initial);
  const setC = (i: number, patch: Partial<DraftComponent>) =>
    setD({ ...d, components: d.components.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const total = d.components.reduce((x, c) => x + (Number(c.weightage) || 0), 0);
  const warnings = draftWarnings(d);

  return (
    <Card className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Course no.">
          <input value={d.courseCode} onChange={(e) => setD({ ...d, courseCode: e.target.value })} className="w-28 rounded border border-zinc-300 px-2 py-1" />
        </Field>
        <Field label="Title">
          <input value={d.courseTitle} onChange={(e) => setD({ ...d, courseTitle: e.target.value })} className="w-72 rounded border border-zinc-300 px-2 py-1" />
        </Field>
        <Field label="Short name">
          <input value={d.short} onChange={(e) => setD({ ...d, short: e.target.value })} className="w-20 rounded border border-zinc-300 px-2 py-1" />
        </Field>
        <span className="ml-auto text-xs text-zinc-400">{meta}</span>
      </div>

      <div>
        <h2 className="mb-2 text-sm font-medium">Evaluation scheme: check each row against the handout line under it</h2>
        <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {d.components.map((c, i) => {
            const issues = rowIssues(c);
            const past = !!c.date && c.date < today;
            return (
              <div key={i} className={`p-3 ${c.include ? "" : "opacity-50"}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <input type="checkbox" checked={c.include} onChange={(e) => setC(i, { include: e.target.checked })} title="Include in my plan" />
                  <input value={c.name} onChange={(e) => setC(i, { name: e.target.value })} className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-1" />
                  <select value={c.kind} onChange={(e) => setC(i, { kind: e.target.value as DraftComponent["kind"] })} className="rounded border border-zinc-300 px-1 py-1">
                    {COMPONENT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                  <span className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={c.weightage}
                      onChange={(e) => setC(i, { weightage: Number(e.target.value) })}
                      className="w-16 rounded border border-zinc-300 px-2 py-1 text-right tabular-nums"
                    />
                    %
                  </span>
                  <input type="date" value={c.date} onChange={(e) => setC(i, { date: e.target.value })} className="rounded border border-zinc-300 px-2 py-1" />
                  {!c.date && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">TBA</span>}
                  {past && <span className="text-xs text-zinc-400">already past</span>}
                </div>
                <p className="mt-1.5 pl-6 font-mono text-[11px] leading-snug text-zinc-500">
                  “{c.sourceQuote}”{c.dateText && c.date ? <span className="text-zinc-400"> · read as {formatShort(c.date)}</span> : null}
                </p>
                {issues.length > 0 && <p className="mt-1 pl-6 text-xs font-medium text-red-700">Check this row: {issues.join("; ")}.</p>}
              </div>
            );
          })}
          <div className={`flex justify-between px-3 py-2 text-sm font-medium ${Math.abs(total - 100) > 0.5 ? "text-red-700" : "text-emerald-700"}`}>
            <span>Total</span>
            <span className="tabular-nums">{Math.round(total * 10) / 10}%</span>
          </div>
        </div>
      </div>

      {d.topics.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-medium">Syllabus topics from the course plan (used for revision tasks)</h2>
          <div className="flex flex-wrap gap-1.5">
            {d.topics.map((t, i) => (
              <span key={i} className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700">
                {t.name} <span className="text-zinc-400">· {t.lectures} lec</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {warnings.map((w) => (
            <li key={w}>▲ {w}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4 text-sm">
        {isDemo ? (
          <>
            <button onClick={() => onConfirm(d, "add")} className="rounded-md bg-zinc-900 px-3 py-1.5 text-white hover:bg-zinc-700">
              Add to the demo semester
            </button>
            <button onClick={() => onConfirm(d, "fresh")} className="rounded-md border border-zinc-300 px-3 py-1.5 hover:bg-zinc-100">
              Start my own semester with this course
            </button>
          </>
        ) : (
          <button onClick={() => onConfirm(d, "add")} className="rounded-md bg-zinc-900 px-3 py-1.5 text-white hover:bg-zinc-700">
            Add to my plan
          </button>
        )}
        <button onClick={onCancel} className="text-zinc-500 underline hover:text-zinc-800">
          Cancel
        </button>
      </div>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-zinc-500">
      {label}
      <span className="text-sm text-zinc-900">{children}</span>
    </label>
  );
}
