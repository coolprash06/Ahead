"use client";

// Home: resources (left), doubt chat (centre), profile (top right).
// Narrow screens stack them: profile, chat, then resources behind a toggle.

import { useEffect, useRef, useState } from "react";
import type { Citation } from "@/lib/ai/chat";
import { COURSE } from "@/lib/course";
import { fetchResources, type Resources } from "@/lib/resources";
import { useAppState } from "@/lib/store";
import { ChatPanel } from "./ChatPanel";
import { ProfileCard } from "./ProfileCard";
import { ResourcePreview } from "./ResourcePreview";
import { ResourcesPanel } from "./ResourcesPanel";
import { Loading } from "./ui";

export function HomeView() {
  const s = useAppState();
  /** Source key the chat is limited to. */
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; cite: Citation | null } | null>(null);
  /** Last opened resource, highlighted in the list. */
  const [selected, setSelected] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [resources, setResources] = useState<Resources | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    fetchResources(ctl.signal)
      .then(setResources)
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : "Request failed.");
      });
    return () => ctl.abort();
  }, []);

  if (error) return <p className="panel p-4 text-sm text-red-700">Couldn&apos;t load the course resources: {error} Reload the page to try again.</p>;
  if (!s || !resources) return <Loading />;

  const open = (key: string, cite: Citation | null = null) => {
    setSelected(key);
    setPreview({ key, cite });
  };
  const ask = (key: string) => {
    setFile(key);
    setPreview(null);
    // After the dialog has closed (it hands focus back to whatever opened it).
    requestAnimationFrame(() => input.current?.focus());
  };
  const changed = (r: Resources) => {
    setResources(r);
    if (file && !r.sources.some((x) => x.key === file)) setFile(null);
  };
  const source = resources.sources.find((x) => x.key === preview?.key);

  return (
    <div className="grid grid-cols-1 gap-4 lg:h-full lg:grid-cols-[250px_minmax(0,1fr)_260px] lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[310px_minmax(0,1fr)_320px]">
      <h1 className="sr-only">{COURSE.title}</h1>
      <div className="min-w-0 lg:order-3 lg:min-h-0">
        <ProfileCard twin={s.twin} />
      </div>
      <div className="min-w-0 lg:order-2 lg:min-h-0">
        <ChatPanel twin={s.twin} sources={resources.sources} file={file} onClearFile={() => setFile(null)} onOpenCitation={(c) => open(c.source, c)} inputRef={input} />
      </div>
      <div className="min-w-0 lg:order-1 lg:min-h-0">
        <ResourcesPanel twin={s.twin} resources={resources} onChange={changed} selected={selected} file={file} onOpen={open} onAsk={ask} />
      </div>
      {source && <ResourcePreview key={source.key} source={source} cite={preview!.cite} onClose={() => setPreview(null)} onAsk={() => ask(source.key)} />}
    </div>
  );
}
