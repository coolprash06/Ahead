"use client";

// Preview of one resource: the original PDF / transcript / note when the server
// has it, else the text from the search index, else "not available".

import { useEffect, useRef, useState } from "react";
import type { Citation } from "@/lib/ai/chat";
import { sourceLabel, type MaterialSource } from "@/lib/rag/courses";
import type { MaterialPreview, PreviewBlock } from "@/lib/rag/previewTypes";
import { Markdown } from "./Markdown";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function ResourcePreview({ source, cite, onClose, onAsk }: { source: MaterialSource; cite: Citation | null; onClose: () => void; onAsk: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<MaterialPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    fetch(`/api/material/${encodeURIComponent(source.key)}`, { signal: ctl.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
        setData(body as MaterialPreview);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't open this resource.");
      });
    return () => ctl.abort();
  }, [source.key]);

  const label = sourceLabel(source);
  // The cited page, else the first page of a textbook section.
  const page = cite?.page ?? source.pages?.[0]?.[0];
  const pdf = data?.mode === "pdf" ? `${data.url}${page ? `#page=${page}` : ""}` : null;

  return (
    <dialog
      ref={dialog}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="panel m-auto h-[92dvh] max-h-none w-[min(1000px,96vw)] max-w-none overflow-hidden p-0 backdrop:bg-black/70"
    >
      <div className="flex h-full flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b-[3px] border-black bg-bedrock px-3 py-2">
          <h2 className="min-w-0 flex-1 text-sm font-bold text-paper [overflow-wrap:anywhere]">{label}</h2>
          {pdf && (
            <a href={pdf} target="_blank" rel="noreferrer" className="btn btn-sm">
              Open in new tab
            </a>
          )}
          <button type="button" onClick={onAsk} className="btn btn-sm btn-go">
            Ask about this
          </button>
          <button type="button" onClick={onClose} aria-label="Close preview" className="btn btn-sm">
            ✕
          </button>
        </div>
        {cite && (
          <div className="max-h-[25%] shrink-0 overflow-y-auto border-b-[3px] border-black bg-amber-100 px-3 py-2 text-xs">
            <span className="font-bold">
              Cited{cite.page ? ` from p. ${cite.pageLabel ?? cite.page}` : ""}
              {cite.section ? ` · ${cite.section}` : ""}:
            </span>{" "}
            <span className="italic">“{cite.passage}”</span>
          </div>
        )}
        {data?.mode === "indexed" && (
          <p className="shrink-0 border-b-2 border-black bg-cyan-100 px-3 py-1.5 text-xs">The original file isn&apos;t on this server. This is the text Ahead searches, so layout and images are missing.</p>
        )}
        {error && <p className="p-4 text-sm text-red-700">{error}</p>}
        {!data && !error && <p className="animate-pulse p-4 text-sm text-zinc-500">Opening…</p>}
        {data?.mode === "unavailable" && (
          <div className="space-y-1 p-4 text-sm">
            <p className="font-bold">Original not available</p>
            <p>This file isn&apos;t on this server. {data.reason}</p>
          </div>
        )}
        {pdf && <iframe src={pdf} title={label} className="min-h-0 w-full flex-1 bg-white" />}
        {(data?.mode === "original" || data?.mode === "indexed") && <Blocks blocks={data.blocks} sourceKey={source.key} cite={cite} />}
      </div>
    </dialog>
  );
}

function Blocks({ blocks, sourceKey, cite }: { blocks: PreviewBlock[]; sourceKey: string; cite: Citation | null }) {
  const box = useRef<HTMLDivElement>(null);
  // The block holding the start of the cited passage (or the cited figure) is marked and scrolled to.
  const needle = cite ? norm(cite.passage).split(" ").slice(0, 8).join(" ") : "";
  const figure = cite?.image ? blocks.findIndex((b) => b.kind === "figure" && b.text === cite.image) : -1;
  const cited = figure >= 0 ? figure : needle ? blocks.findIndex((b) => b.kind !== "figure" && norm(b.text).includes(needle)) : -1;

  useEffect(() => {
    box.current?.querySelector("[data-cited]")?.scrollIntoView({ block: "start" });
  }, [cited]);

  return (
    <div ref={box} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-white p-4 text-sm leading-relaxed">
      {blocks.map((b, i) => (
        <div key={i} data-cited={i === cited ? "" : undefined} className={i === cited ? "border-l-4 border-gold pl-3" : ""}>
          {b.label && <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-zinc-500">{b.label}</h3>}
          {b.kind === "figure" ? (
            // eslint-disable-next-line @next/next/no-img-element -- local file of unknown size, served by our own route
            <img src={`/api/material/${encodeURIComponent(sourceKey)}/file?figure=${encodeURIComponent(b.text)}`} alt={`Figure in this note (${b.text})`} className="max-w-full border-2 border-black" />
          ) : b.kind === "markdown" ? (
            <Markdown text={spaced(b.text)} />
          ) : (
            <p className="whitespace-pre-line [overflow-wrap:anywhere]">{b.text}</p>
          )}
        </div>
      ))}
    </div>
  );
}

/** Our small Markdown renderer needs blank lines around headings and lists; notes often skip them. */
function spaced(md: string): string {
  const type = (l: string) => (/^#{1,6}\s/.test(l) ? "heading" : /^\s*[-*]\s+/.test(l) ? "bullet" : /^\s*\d+[.)]\s+/.test(l) ? "number" : "text");
  const out: string[] = [];
  let code = false;
  let prev = "";
  for (const line of md.split("\n")) {
    const fence = line.trim().startsWith("```");
    if (code || fence) {
      if (fence) code = !code;
      prev = "";
      out.push(line);
      continue;
    }
    const t = line.trim() ? type(line) : "";
    if (prev && t && (t !== prev || t === "heading")) out.push("");
    out.push(line.replace(/^#{5,6}\s/, "#### "));
    prev = t;
  }
  return out.join("\n");
}
