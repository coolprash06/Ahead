"use client";

// Dialogs of the resources panel (local only): upload a file, and review the AI's chapter suggestions.

import { useEffect, useRef, useState } from "react";
import type { TagSuggestion } from "@/lib/ai/tags";
import { CHAPTER_IDS, CHAPTERS, type ChapterId } from "@/lib/course";
import { sourceLabel, type MaterialSource } from "@/lib/rag/courses";
import { MAX_UPLOAD_MB, saveTags, type Resources, type UploadKind } from "@/lib/resources";
import { postWithStatus } from "@/lib/statusStream";

const KINDS: Record<UploadKind, { label: string; accept: string; hint: string }> = {
  transcript: { label: "Lecture transcript", accept: ".txt,.md,.pdf", hint: "Put the lecture number in the file name, e.g. lecture-05.txt." },
  slides: { label: "Slides", accept: ".pdf", hint: "PDF only: export PowerPoint files first." },
  notes: { label: "Notes", accept: ".md,.txt,.pdf", hint: "Images linked in a .md note are found only if they are already in the notes folder." },
  "course-paper": { label: "Course paper", accept: ".pdf", hint: "Given in class or listed in the handout. Always searched in full." },
  textbook: { label: "Textbook", accept: ".pdf", hint: "Figures in textbooks are not read." },
  "other-paper": { label: "Other paper", accept: ".pdf", hint: "Extra reading: ranked last. General questions use the abstract, unless you mark it as discussed in detail." },
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

function Modal({ title, locked = false, onClose, children }: { title: string; /** Can't be closed right now. */ locked?: boolean; onClose: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        // File inputs fire their own (bubbling) cancel event.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!locked) onClose();
      }}
      className="panel m-auto max-h-[92dvh] w-[min(620px,96vw)] max-w-none overflow-y-auto p-0 backdrop:bg-black/70"
    >
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b-[3px] border-black bg-bedrock px-3 py-2">
        <h2 className="min-w-0 flex-1 text-sm font-bold text-paper">{title}</h2>
        <button type="button" onClick={onClose} disabled={locked} aria-label="Close" className="btn btn-sm disabled:opacity-50">
          ✕
        </button>
      </div>
      <div className="p-4 text-sm">{children}</div>
    </dialog>
  );
}

export function ChapterPicker({ value, onChange, disabled }: { value: ChapterId[]; onChange: (v: ChapterId[]) => void; disabled?: boolean }) {
  return (
    <div role="group" aria-label="Chapters" className="flex flex-wrap gap-1">
      {CHAPTERS.map((c) => {
        const on = value.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            title={c.covers}
            onClick={() => onChange(CHAPTER_IDS.filter((id) => (id === c.id ? !on : value.includes(id))))}
            className={`border-2 border-black px-1.5 py-0.5 text-[11px] font-semibold disabled:opacity-50 ${on ? "bg-diamond" : "bg-white hover:bg-cyan-100"}`}
          >
            {c.title}
          </button>
        );
      })}
    </div>
  );
}

export function UploadDialog({ onClose, onUploaded }: { onClose: () => void; onUploaded: (r: Resources, key: string, suggest: boolean) => void }) {
  const [kind, setKind] = useState<UploadKind>("transcript");
  const [file, setFile] = useState<File | null>(null);
  const [chapters, setChapters] = useState<ChapterId[]>([]);
  const [suggest, setSuggest] = useState(false);
  const [captions, setCaptions] = useState(false);
  const [pages, setPages] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasFigures = kind === "slides" || kind === "notes";

  async function upload() {
    if (!file) return;
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return setError(`The file is too big (${MAX_UPLOAD_MB} MB at most).`);
    setError(null);
    setBusy("Uploading…");
    const body = new FormData();
    body.set("file", file);
    body.set("kind", kind);
    body.set("chapters", chapters.join(","));
    body.set("pages", kind === "textbook" ? pages : "");
    body.set("captions", hasFigures && captions ? "1" : "0");
    try {
      const res = await postWithStatus<{ key: string; resources: Resources }>("/api/resources", { body }, setBusy);
      onUploaded(res.resources, res.key, suggest && !chapters.length);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  }

  return (
    <Modal title="Upload a resource" locked={!!busy} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void upload();
        }}
      >
        <fieldset disabled={!!busy} className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-bold">Type</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as UploadKind)} className="w-full border-2 border-black bg-white px-2 py-1">
              {(Object.keys(KINDS) as UploadKind[]).map((k) => (
                <option key={k} value={k}>
                  {KINDS[k].label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold">File</span>
            <input type="file" required accept={KINDS[kind].accept} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="w-full border-2 border-black bg-white px-2 py-1" />
            <span className="mt-1 block text-[11px] text-zinc-500">{KINDS[kind].hint}</span>
          </label>
          {kind === "textbook" && (
            <label className="block">
              <span className="mb-1 block text-xs font-bold">Pages (optional)</span>
              <input value={pages} onChange={(e) => setPages(e.target.value)} placeholder="277-299, 340" maxLength={200} className="w-full border-2 border-black bg-white px-2 py-1" />
              <span className="mt-1 block text-[11px] text-zinc-500">PDF page numbers, as your PDF viewer counts them. Empty = the whole book.</span>
            </label>
          )}
          <div>
            <span className="mb-1 block text-xs font-bold">Chapters (optional)</span>
            <ChapterPicker value={chapters} onChange={setChapters} disabled={!!busy} />
            {!chapters.length && (
              <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-xs">
                <input type="checkbox" checked={suggest} onChange={(e) => setSuggest(e.target.checked)} />
                Let AI suggest chapters after indexing (you confirm them)
              </label>
            )}
          </div>
          {hasFigures && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs">
              <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
              Describe figures with AI so they can be searched (slower, uses your Groq quota)
            </label>
          )}
          <p className="text-[11px] text-zinc-500">The file stays on this computer. Its text is sent to Qdrant for search, and figures to Groq if you tick the box above.</p>
          <button type="submit" disabled={!file || !!busy} className="btn btn-go disabled:opacity-50">
            Upload and index
          </button>
        </fieldset>
      </form>
      {busy && (
        <p role="status" className="mt-3 animate-pulse border-2 border-black bg-cyan-100 px-2 py-1.5 text-xs">
          {busy} Keep this tab open.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 border-2 border-black bg-red-100 px-2 py-1.5 text-xs text-red-900">
          Not added: {error}
        </p>
      )}
    </Modal>
  );
}

export type SuggestState = { status: string } | { error: string } | { suggestions: TagSuggestion[]; failed: number };

export function SuggestDialog({ state, sources, onClose, onSaved }: { state: SuggestState; sources: MaterialSource[]; onClose: () => void; onSaved: (r: Resources) => void }) {
  return (
    <Modal title="Suggested chapters" onClose={onClose}>
      {"status" in state ? (
        <p role="status" className="animate-pulse text-xs text-zinc-600">
          {state.status}
        </p>
      ) : "error" in state ? (
        <p role="alert" className="text-red-700">
          {state.error}
        </p>
      ) : (
        <SuggestReview {...state} sources={sources} onSaved={onSaved} />
      )}
    </Modal>
  );
}

function SuggestReview({ suggestions, failed, sources, onSaved }: { suggestions: TagSuggestion[]; failed: number; sources: MaterialSource[]; onSaved: (r: Resources) => void }) {
  const [rows, setRows] = useState(() => suggestions.map((s) => ({ ...s, accept: true })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accepted = rows.filter((r) => r.accept);
  const change = (key: string, patch: Partial<(typeof rows)[number]>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onSaved(await saveTags(Object.fromEntries(accepted.map((r) => [r.key, r.chapters]))));
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-600">Nothing is saved yet. Fix the chapters, untick what you don&apos;t want to save, then confirm.</p>
      {failed > 0 && <p className="border-2 border-black bg-amber-100 px-2 py-1 text-xs">No suggestion for {failed} more. They stay untagged: run it again later.</p>}
      <ul className="space-y-2">
        {rows.map((r) => {
          const src = sources.find((s) => s.key === r.key);
          return (
            <li key={r.key} className={`space-y-1.5 border-2 border-black bg-white p-2 ${r.accept ? "" : "opacity-60"}`}>
              <label className="flex cursor-pointer items-start gap-2 text-xs font-bold">
                <input type="checkbox" checked={r.accept} onChange={(e) => change(r.key, { accept: e.target.checked })} className="mt-0.5" />
                <span className="[overflow-wrap:anywhere]">{src ? sourceLabel(src) : r.key}</span>
              </label>
              <ChapterPicker value={r.chapters} onChange={(chapters) => change(r.key, { chapters })} disabled={!r.accept} />
              <p className="text-[11px] text-zinc-500">
                {r.chapters.length ? "" : "No chapter. "}AI: {r.reason}
              </p>
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <button type="button" onClick={save} disabled={saving || !accepted.length} className="btn btn-go disabled:opacity-50">
        {saving ? "Saving…" : `Save tags for ${accepted.length} resource${accepted.length === 1 ? "" : "s"}`}
      </button>
    </div>
  );
}
