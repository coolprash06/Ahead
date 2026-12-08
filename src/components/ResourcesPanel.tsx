"use client";

// Left of the home screen: every indexed file, grouped by type, with its chapter tags. Click a title
// to preview it, "Ask about this" to limit the chat to it. Uploading, tagging and deleting work only
// when Ahead runs locally (resources.editable).

import { useEffect, useRef, useState } from "react";
import type { TagSuggestion } from "@/lib/ai/tags";
import { PRIVACY_NOTE } from "@/lib/brand";
import { CHAPTERS, chapterTitle, COURSE, type ChapterId } from "@/lib/course";
import { notesCoverage, RESOURCE_GROUPS, sourceLabel, type MaterialSource, type PaperType } from "@/lib/rag/courses";
import { deleteResource, savePaperType, saveTags, type Resources } from "@/lib/resources";
import { postWithStatus } from "@/lib/statusStream";
import { updateTwin } from "@/lib/store";
import { setPaperDetailed, type Twin } from "@/lib/twin";
import { ChapterPicker, SuggestDialog, UploadDialog, type SuggestState } from "./ResourceDialogs";
import { Card, Chip, SectionTitle } from "./ui";

type Filter = "all" | "untagged" | ChapterId;

export function ResourcesPanel({
  twin,
  resources,
  onChange,
  selected,
  file,
  onOpen,
  onAsk,
}: {
  twin: Twin;
  resources: Resources;
  onChange: (r: Resources) => void;
  selected: string | null;
  /** Source key the chat is limited to. */
  file: string | null;
  onOpen: (key: string) => void;
  onAsk: (key: string) => void;
}) {
  const { sources, tags, editable } = resources;
  // Narrow screens only: the list starts folded under the chat.
  const [shown, setShown] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [uploading, setUploading] = useState(false);
  const [suggest, setSuggest] = useState<SuggestState | null>(null);
  const suggestRun = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  // A citation can open a file that is scrolled out of view.
  useEffect(() => {
    if (selected) list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const matches = (s: MaterialSource, f: Filter) => f === "all" || (f === "untagged" ? !tags[s.key] : !!tags[s.key]?.includes(f));
  const count = (f: Filter) => sources.filter((s) => matches(s, f)).length;
  const groups = RESOURCE_GROUPS.map((g) => ({ ...g, sources: sources.filter((s) => s.kind === g.kind && s.paperType === g.paperType && matches(s, filter)) })).filter((g) => g.sources.length > 0);
  const untagged = sources.filter((s) => matches(s, "untagged"));

  async function suggestFor(keys: string[]) {
    const run = ++suggestRun.current;
    // Closing the dialog starts a new run number, so a late answer is dropped.
    const show = (s: SuggestState) => run === suggestRun.current && setSuggest(s);
    show({ status: "Asking the AI…" });
    try {
      const res = await postWithStatus<{ suggestions: TagSuggestion[]; failed: number }>(
        "/api/resources/suggest",
        { headers: { "content-type": "application/json" }, body: JSON.stringify({ keys }) },
        (status) => show({ status }),
      );
      show({ suggestions: res.suggestions, failed: res.failed });
    } catch (e) {
      show({ error: e instanceof Error ? e.message : "Couldn't get suggestions." });
    }
  }
  const closeSuggest = () => {
    suggestRun.current++;
    setSuggest(null);
  };

  return (
    <div className="flex min-h-0 flex-col gap-3 lg:h-full">
      <button type="button" onClick={() => setShown(!shown)} aria-expanded={shown} aria-controls="resources" className="btn btn-gold w-full lg:hidden">
        {shown ? "Hide resources ▲" : `Show resources (${sources.length}) ▼`}
      </button>
      <div id="resources" className={`min-h-0 lg:block lg:h-full ${shown ? "" : "hidden"}`}>
        <Card className="flex flex-col p-0! lg:h-full">
          <div className="space-y-2 border-b-[3px] border-black px-3 pt-3 pb-2">
            <SectionTitle
              icon="book"
              right={
                <button type="button" disabled={!editable} onClick={() => setUploading(true)} className="btn btn-sm disabled:cursor-not-allowed disabled:opacity-50">
                  Upload
                </button>
              }
            >
              Resources
            </SectionTitle>
            <p className="text-xs text-zinc-500">
              {COURSE.code} · {COURSE.title}
            </p>
            {!editable && <p className="text-[11px] text-zinc-500">Uploading and tagging only work when Ahead runs on your own computer.</p>}
            <label className="flex items-center gap-2 text-xs">
              <span className="font-bold">Chapter</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="min-w-0 flex-1 border-2 border-black bg-white px-1 py-0.5">
                <option value="all">All ({sources.length})</option>
                {CHAPTERS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({count(c.id)})
                  </option>
                ))}
                <option value="untagged">Not tagged yet ({untagged.length})</option>
              </select>
            </label>
            {editable && untagged.length > 0 && (
              <button type="button" onClick={() => suggestFor(untagged.map((s) => s.key))} className="btn btn-sm w-full">
                AI suggest tags ({untagged.length})
              </button>
            )}
          </div>
          <div ref={list} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
            {groups.length === 0 && <p className="text-xs text-zinc-500">{filter === "all" ? "No resources yet." : filter === "untagged" ? "Everything is tagged." : `Nothing is tagged ${chapterTitle(filter)} yet.`}</p>}
            {groups.map((g) => (
              <div key={g.label}>
                <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-zinc-600">
                  {g.label} <span className="font-medium text-zinc-400">{g.sources.length}</span>
                </h3>
                <ul className="space-y-1.5">
                  {g.sources.map((x) => (
                    <ResourceRow
                      key={x.key}
                      source={x}
                      tags={tags[x.key]}
                      editable={editable}
                      onChange={onChange}
                      sharesFile={sources.some((s) => s.key !== x.key && s.kind === x.kind && s.file === x.file)}
                      twin={twin}
                      selected={x.key === selected}
                      asking={x.key === file}
                      onOpen={() => onOpen(x.key)}
                      onAsk={() => onAsk(x.key)}
                    />
                  ))}
                </ul>
                {g.kind === "notes" && filter === "all" && <p className="mt-1 text-[11px] text-zinc-500">{notesCoverage(sources).line}</p>}
              </div>
            ))}
            <p className="text-[11px] leading-snug text-zinc-500">{PRIVACY_NOTE}</p>
          </div>
        </Card>
      </div>
      {uploading && (
        <UploadDialog
          onClose={() => setUploading(false)}
          onUploaded={(r, key, wantsTags) => {
            onChange(r);
            setUploading(false);
            setFilter("all");
            if (wantsTags) void suggestFor([key]);
          }}
        />
      )}
      {suggest && (
        <SuggestDialog
          state={suggest}
          sources={sources}
          onClose={closeSuggest}
          onSaved={(r) => {
            onChange(r);
            closeSuggest();
          }}
        />
      )}
    </div>
  );
}

function ResourceRow({
  source,
  tags,
  editable,
  onChange,
  sharesFile,
  twin,
  selected,
  asking,
  onOpen,
  onAsk,
}: {
  source: MaterialSource;
  /** undefined = not tagged yet. */
  tags: ChapterId[] | undefined;
  editable: boolean;
  onChange: (r: Resources) => void;
  /** Another section of the same book uses this file. */
  sharesFile: boolean;
  twin: Twin;
  selected: boolean;
  asking: boolean;
  onOpen: () => void;
  onAsk: () => void;
}) {
  /** Chapters being edited, or null. */
  const [draft, setDraft] = useState<ChapterId[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = sourceLabel(source);
  const pages = source.pages?.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join(", ");
  const detail = [source.date, pages && `PDF pp. ${pages}`, source.figures ? `${source.figures} figure${source.figures === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ");
  const paper = source.kind === "paper" ? source.key.replace(/^P-/, "") : null;
  const detailed = !!paper && twin.detailedPapers.includes(paper);

  async function run(work: () => Promise<Resources>) {
    setBusy(true);
    setError(null);
    try {
      onChange(await work());
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
    setBusy(false);
  }
  const remove = () => {
    const what = sharesFile ? "This removes the section from the search index, with its tags. The book's PDF stays, because other sections use it." : `This deletes ${source.file} from this computer, its passages in the search index and its tags. It can't be undone.`;
    if (window.confirm(`Delete "${label}"?\n\n${what}`)) void run(() => deleteResource(source.key));
  };

  return (
    <li aria-current={selected} className={`border-2 border-black text-xs ${selected ? "bg-amber-100" : "bg-white"}`}>
      <button type="button" onClick={onOpen} title={`Preview ${label}`} className="block w-full px-2 pt-1.5 text-left hover:underline">
        <span className="font-medium text-zinc-900 [overflow-wrap:anywhere]">{label}</span>
      </button>
      <div className="flex items-center gap-2 px-2 pb-1.5">
        <span className="text-[11px] text-zinc-500">{detail}</span>
        <button
          type="button"
          onClick={onAsk}
          aria-label={`Ask about this: ${label}`}
          aria-pressed={asking}
          title="The chat answers only from this file"
          className={`ml-auto shrink-0 border-2 border-black px-1.5 text-[11px] font-bold ${asking ? "bg-diamond" : "bg-paper hover:bg-cyan-100"}`}
        >
          {asking ? "Asking about this" : "Ask about this"}
        </button>
      </div>
      {draft ? (
        <div className="space-y-1.5 border-t-2 border-black px-2 py-1.5">
          <ChapterPicker value={draft} onChange={setDraft} disabled={busy} />
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => run(() => saveTags({ [source.key]: draft }))} className="btn btn-sm btn-go disabled:opacity-50">
              {draft.length ? "Save" : "Save: no chapter"}
            </button>
            <button type="button" disabled={busy} onClick={() => setDraft(null)} className="btn btn-sm">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        (editable || !!tags?.length) && (
          <div className="flex flex-wrap items-center gap-1 px-2 pb-1.5">
            {tags?.map((c) => (
              <Chip key={c} tone="cyan" className="px-1! py-0! text-[11px]!">
                {chapterTitle(c)}
              </Chip>
            ))}
            {editable && (
              <>
                {!tags?.length && <span className="text-[11px] text-zinc-500">{tags ? "No chapter" : "Not tagged"}</span>}
                <button type="button" disabled={busy} onClick={() => setDraft(tags ?? [])} aria-label={`Edit chapters of ${label}`} className="text-[11px] font-bold underline">
                  Edit tags
                </button>
                <button type="button" disabled={busy} onClick={remove} aria-label={`Delete ${label}`} className="ml-auto text-[11px] text-red-700 underline">
                  Delete
                </button>
              </>
            )}
          </div>
        )
      )}
      {error && (
        <p role="alert" className="px-2 pb-1.5 text-[11px] text-red-700">
          {error}
        </p>
      )}
      {paper && (
        <div className="border-t-2 border-black px-2 py-1 text-[11px] text-zinc-600">
          {editable && (
            <select
              value={source.paperType ?? ""}
              disabled={busy}
              onChange={(e) => {
                const type = e.target.value as PaperType;
                void run(() => savePaperType(source.key, type));
              }}
              aria-label={`Course or other paper: ${label}`}
              className="mb-1 w-full border-2 border-black bg-white px-1"
            >
              {!source.paperType && <option value="">Choose: course or other paper…</option>}
              <option value="course">Course paper (in class or handout)</option>
              <option value="other">Other paper</option>
            </select>
          )}
          {source.paperType === "course" ? (
            <div className="text-zinc-500">Full paper is searched.</div>
          ) : (
            <>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={detailed} onChange={(e) => updateTwin((t) => setPaperDetailed(t, paper, e.target.checked))} />
                Discussed in detail in class
              </label>
              <div className="text-zinc-500">{detailed ? "Full paper is searched." : "General questions only use the abstract, at low weight."}</div>
            </>
          )}
        </div>
      )}
    </li>
  );
}
