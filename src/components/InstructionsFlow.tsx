"use client";

// Custom instructions, in two steps: the student writes them in their own
// words, then checks the rules the AI read from them. Nothing is saved before
// they confirm. Used on the first visit and by "Rewrite from text" on Your Twin.

import { useState } from "react";
import type { ParsedInstructions } from "@/lib/ai/instructions";
import { postWithStatus } from "@/lib/statusStream";
import { MAX_RULES_CHARS, STYLE_LABEL, type Learning, type Rule } from "@/lib/twin";
import { RuleEditor } from "./RuleEditor";

const PLACEHOLDER =
  "I'm a 3rd-year CS student, weak at probability. Explain with analogies first, then the formal idea. Keep answers short. Always end with one check question. Never give long maths derivations unless I ask.";

type Review = Omit<ParsedInstructions, "rules"> & { rules: Rule[] };

export function InstructionsFlow({
  initialText = "",
  note,
  onSave,
  exit,
}: {
  initialText?: string;
  note?: string;
  onSave: (rawText: string, rules: Rule[], learning: Partial<Learning>) => void;
  /** Leave without saving. */
  exit: { label: string; onClick: () => void };
}) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const raw = text.trim();

  async function summarise() {
    if (!raw || busy) return;
    setError(null);
    setBusy("Reading your instructions…");
    try {
      const res = await postWithStatus<ParsedInstructions>("/api/instructions", { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: raw }) }, setBusy);
      setReview({ ...res, rules: res.rules.map((r) => ({ ...r, id: crypto.randomUUID() })) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read your instructions.");
    } finally {
      setBusy(null);
    }
  }
  const saveAsIs = () => onSave(raw, [{ id: crypto.randomUUID(), tag: "explanation", text: raw, quote: null }], {});

  if (review) {
    return <ReviewStep review={review} onChange={setReview} onBack={() => setReview(null)} onSave={() => onSave(raw, review.rules, review.learning)} onSaveAsIs={saveAsIs} />;
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void summarise();
      }}
      className="space-y-3"
    >
      <textarea
        aria-label="Your instructions"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        readOnly={!!busy}
        rows={9}
        maxLength={MAX_RULES_CHARS}
        placeholder={PLACEHOLDER}
        className="w-full px-3 py-2 text-sm"
      />
      <p className="text-xs text-zinc-600">
        {text.length}/{MAX_RULES_CHARS} characters. {note}
      </p>
      {error && (
        <div role="alert" className="space-y-2 border-2 border-black bg-red-100 p-3 text-sm text-red-900">
          <p>{error}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void summarise()} className="btn btn-sm btn-gold">
              Retry
            </button>
            <button type="button" onClick={saveAsIs} className="btn btn-sm">
              Save my text as-is
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={!raw || !!busy} className="btn btn-go disabled:opacity-40">
          Continue
        </button>
        <button type="button" onClick={exit.onClick} className="btn">
          {exit.label}
        </button>
        {busy && (
          <span role="status" className="animate-pulse text-sm text-zinc-600">
            {busy}
          </span>
        )}
      </div>
    </form>
  );
}

function ReviewStep({ review, onChange, onBack, onSave, onSaveAsIs }: { review: Review; onChange: (r: Review) => void; onBack: () => void; onSave: () => void; onSaveAsIs: () => void }) {
  const { rules, learning, unclear, dropped } = review;
  const fields: { key: keyof Learning; label: string; value: string }[] = [];
  if (learning.styles) fields.push({ key: "styles", label: "Explanation style", value: learning.styles.map((x) => STYLE_LABEL[x]).join(", ") });
  if (learning.depth) fields.push({ key: "depth", label: "Answer length", value: learning.depth });
  if (learning.mathComfort) fields.push({ key: "mathComfort", label: "Comfort with maths", value: `${learning.mathComfort}/5` });
  if (typeof learning.prefersCode === "boolean") fields.push({ key: "prefersCode", label: "Likes code snippets", value: learning.prefersCode ? "yes" : "no" });
  const remove = (key: keyof Learning) => {
    const rest = { ...learning };
    delete rest[key];
    onChange({ ...review, learning: rest });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600">This is what the tutor will follow. Change anything that&apos;s wrong, then save.</p>
      {dropped > 0 && (
        <p className="text-xs text-zinc-600">
          {dropped} suggested rule{dropped === 1 ? " was" : "s were"} left out because {dropped === 1 ? "it" : "they"} couldn&apos;t be matched to your words.
        </p>
      )}
      {unclear.length > 0 && (
        <div className="border-2 border-black bg-amber-100 p-3 text-sm text-amber-900">
          <h3 className="font-bold">Not clear yet</h3>
          <ul className="list-disc pl-5">
            {unclear.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
          <p className="mt-1 text-xs">Answer by adding a rule, or go back and edit your text. You can also leave it.</p>
        </div>
      )}
      {fields.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-bold">How you learn</h3>
          <ul className="space-y-1 text-sm">
            {fields.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center gap-2">
                <span>
                  {f.label}: <strong>{f.value}</strong>
                </span>
                <button type="button" onClick={() => remove(f.key)} aria-label={`Remove ${f.label}`} className="btn btn-sm">
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <RuleEditor
        rules={rules}
        onChange={(next) => onChange({ ...review, rules: next })}
        footer={(editing) => (
          <>
            <button type="button" disabled={editing || (rules.length === 0 && fields.length === 0)} onClick={onSave} className="btn btn-go disabled:opacity-40">
              Save
            </button>
            <button type="button" disabled={editing} onClick={onBack} className="btn disabled:opacity-40">
              Back to edit text
            </button>
            {rules.length === 0 && (
              <button type="button" disabled={editing} onClick={onSaveAsIs} className="btn disabled:opacity-40">
                Save my text as-is
              </button>
            )}
          </>
        )}
      />
    </div>
  );
}
