"use client";

// The student's rules, grouped by tag: edit, delete, add. Enforces the cap on
// rules sent with every chat message (twin.ts ruleProblem).

import { useState } from "react";
import { MAX_RULES, MAX_RULES_CHARS, RULE_TAGS, ruleProblem, rulesChars, type Rule, type RuleTag } from "@/lib/twin";

const TAG_LABEL: Record<RuleTag, string> = { situation: "Your situation", explanation: "How to explain", always: "Always", never: "Never" };

/** Rule being written: `id` is null for a new one. */
type Draft = { id: string | null; tag: RuleTag; text: string };

export function RuleEditor({
  rules,
  onChange,
  footer,
}: {
  rules: Rule[];
  onChange: (rules: Rule[]) => void;
  /** Buttons below the list; `editing` = a rule is open and not saved yet. */
  footer: (editing: boolean) => React.ReactNode;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);

  function save({ id, tag, text }: Draft) {
    const clean = text.trim();
    if (id === null) onChange([...rules, { id: crypto.randomUUID(), tag, text: clean, quote: null }]);
    else onChange(rules.map((r) => (r.id === id ? { id, tag, text: clean, quote: r.text === clean ? r.quote : null } : r)));
    setDraft(null);
  }
  const form = draft && <DraftForm draft={draft} problem={ruleProblem(rules, draft.text, draft.id)} onChange={setDraft} onSave={() => save(draft)} onCancel={() => setDraft(null)} />;

  return (
    <div className="space-y-4">
      {rules.length === 0 && <p className="text-sm text-zinc-600">No rules yet.</p>}
      {RULE_TAGS.map((tag) => {
        const group = rules.filter((r) => r.tag === tag);
        return (
          group.length > 0 && (
            <div key={tag}>
              <h3 className="mb-1 text-sm font-bold">{TAG_LABEL[tag]}</h3>
              <ul className="space-y-2">
                {group.map((r) => (
                  <li key={r.id} className="border-2 border-black bg-white p-2">
                    {draft?.id === r.id ? (
                      form
                    ) : (
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="min-w-0 flex-1 basis-60">
                          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{r.text}</p>
                          {r.quote && <p className="text-xs italic text-zinc-600">You said: “{r.quote}”</p>}
                        </div>
                        <button type="button" disabled={!!draft} onClick={() => setDraft({ id: r.id, tag: r.tag, text: r.text })} aria-label={`Edit rule: ${r.text}`} className="btn btn-sm disabled:opacity-40">
                          Edit
                        </button>
                        <button type="button" disabled={!!draft} onClick={() => onChange(rules.filter((x) => x.id !== r.id))} aria-label={`Delete rule: ${r.text}`} className="btn btn-sm disabled:opacity-40">
                          Delete
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
      {draft?.id === null && <div className="border-2 border-black bg-white p-2">{form}</div>}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!!draft || rules.length >= MAX_RULES || rulesChars(rules) >= MAX_RULES_CHARS}
          onClick={() => setDraft({ id: null, tag: "explanation", text: "" })}
          className="btn btn-sm disabled:opacity-40"
        >
          Add a rule
        </button>
        <span className="text-xs text-zinc-600">
          {rules.length}/{MAX_RULES} rules, {rulesChars(rules)}/{MAX_RULES_CHARS} characters
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {footer(!!draft)}
        {draft && <span className="text-xs text-zinc-600">Save or cancel the rule you&apos;re editing first.</span>}
      </div>
    </div>
  );
}

function DraftForm({ draft, problem, onChange, onSave, onCancel }: { draft: Draft; problem: string | null; onChange: (d: Draft) => void; onSave: () => void; onCancel: () => void }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onSave();
      }}
      className="space-y-2"
    >
      <textarea aria-label="Rule" value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} rows={2} maxLength={MAX_RULES_CHARS} autoFocus className="w-full px-2 py-1 text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Kind of rule" value={draft.tag} onChange={(e) => onChange({ ...draft, tag: e.target.value as RuleTag })} className="px-2 py-1 text-xs">
          {RULE_TAGS.map((t) => (
            <option key={t} value={t}>
              {TAG_LABEL[t]}
            </option>
          ))}
        </select>
        <button disabled={!!problem} className="btn btn-sm btn-go disabled:opacity-40">
          Save rule
        </button>
        <button type="button" onClick={onCancel} className="btn btn-sm">
          Cancel
        </button>
        {problem && draft.text.trim() && <span className="text-xs text-red-700">{problem}</span>}
      </div>
    </form>
  );
}
