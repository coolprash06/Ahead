// Course material -> citeable chunks (used by the ingest script, Node only).
//
// data/courses/<dir>/
//   transcripts/lecture-NN.txt   header "Lecture:/Date:/Title:/---" (optional); cited "Lecture N: Title"
//   slides/*.pdf                 any name; one chunk per page (short pages merged); cited "<file title> slides, p. X"
//   tutorials/*.pdf              tutorial sheets, treated like slides; cited "<file title> tutorial, p. X"
//   notes/*.md                   Obsidian notes; frontmatter + [[links]] stripped; cited "Notes: <note title>"
//                                ![[image.png]] embeds are returned as ImageRefs (captioned at ingest)
//   papers/*.pdf                 research papers: the ABSTRACT is one low-weight chunk; the body is indexed too
//                                but only searched for papers the student marks "discussed in detail in class"
// Files with "sample" in the name are skipped.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type SourceKind = "transcript" | "slides" | "tutorial" | "notes" | "paper";
export type ChunkKind = "transcript" | "slides" | "tutorial" | "notes" | "image" | "abstract" | "paper";

export interface Source {
  /** "L1", "S-week01-llm-introduction", "T-tutorial-3", "N-intro-to-llm-s-week-2", "P-attention-is-all-you-need" */
  key: string;
  kind: SourceKind;
  title: string;
  /** Lecture number (transcripts only). */
  lecture: number | null;
  date: string | null;
  file: string;
}
/** Back-compat name: transcripts are the "lectures". */
export type Lecture = Source & { lecture: number };

export interface Chunk {
  /** Stable id within the course, e.g. "L01-t-007", "S-week01-llm-introduction-p12", "N-week-2-003", "P-attention-abs". */
  id: string;
  source: string;
  kind: ChunkKind;
  lecture: number | null;
  /** Title of the source (lecture title, slide deck, note, paper). */
  title: string;
  /** Section heading the chunk sits under. */
  section: string | null;
  page: number | null;
  text: string;
  /** Retrieval / emphasis weight: course material 1, paper abstract 0.3, paper body 0.5. */
  weight: number;
  /** Paper slug (abstract + body chunks), for the "discussed in detail" filter. */
  paper: string | null;
  /** Image file name (notes/), for image-caption chunks. */
  image: string | null;
}

export interface ImageRef {
  file: string;
  source: string;
  noteTitle: string;
  section: string | null;
  /** ~60 words of note text before and after the embed. */
  before: string;
  after: string;
}

export const WEIGHT = { abstract: 0.3, paper: 0.5 } as const;
const TARGET_WORDS = 150;
const OVERLAP_SENTENCES = 1;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const SMALL = new Set(["a", "an", "and", "the", "of", "in", "on", "to", "for", "with", "vs"]);
const ACRONYM: Record<string, string> = { llm: "LLM", llms: "LLMs", rnn: "RNN", rnns: "RNNs", nlp: "NLP", rag: "RAG", gpt: "GPT", ai: "AI" };

/** "week01-llm-introduction" -> "Week 1: LLM Introduction"; "attention-is-all-you-need" -> "Attention Is All You Need". */
export function titleFromFile(file: string): string {
  const base = path.basename(file).replace(/\.[^.]+$/, "");
  const wk = /^week[-_ ]?0*(\d+)[-_ ]+(.*)$/i.exec(base);
  const words_ = (wk ? wk[2]! : base).split(/[-_ ]+/).filter(Boolean);
  const titled = words_
    .map((w, i) => ACRONYM[w.toLowerCase()] ?? (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
  return wk ? `Week ${Number(wk[1])}: ${titled}` : titled;
}

// ---------- transcripts ----------

export function parseTranscript(raw: string, file: string): { lecture: Lecture; body: string } {
  const text = raw.replace(/\r\n/g, "\n").replace(/^﻿/, "");
  const fromName = Number(/(\d+)/.exec(path.basename(file))?.[1] ?? 0);
  const sep = /^---\s*$/m.exec(text);
  let head = sep ? text.slice(0, sep.index) : "";
  let body = sep ? text.slice(sep.index + sep[0].length) : text;
  if (!sep) {
    const m = /^(?:\s*(?:Lecture|Date|Title):[^\n]*\n)+/i.exec(text);
    if (m) {
      head = m[0];
      body = text.slice(m[0].length);
    }
  }
  const field = (k: string) => new RegExp(`^\\s*${k}:[ \\t]*(\\S[^\\n]*)$`, "mi").exec(head)?.[1]?.trim() ?? null;
  const n = Number(field("Lecture")) || fromName;
  return {
    lecture: { key: `L${n}`, kind: "transcript", lecture: n, date: field("Date"), title: field("Title") ?? `Lecture ${n}`, file: path.basename(file) },
    body,
  };
}

function sentences(p: string): string[] {
  return p.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [p];
}

/**
 * Sentence chunks of ~150 words with 1-sentence overlap; `heading(line)` returns
 * a section name for heading lines (which start a new chunk), else null.
 */
function chunkBody(src: Source, body: string, heading: (line: string) => string | null, idOf: (i: number) => string): Chunk[] {
  const out: Chunk[] = [];
  let section: string | null = null;
  let buf: string[] = [];
  let bufSection: string | null = null;
  const flush = (keepOverlap: boolean) => {
    if (!buf.length) return;
    out.push({ id: idOf(out.length), source: src.key, kind: src.kind === "notes" ? "notes" : "transcript", lecture: src.lecture, title: src.title, section: bufSection, page: null, text: buf.join(" "), weight: 1, paper: null, image: null });
    buf = keepOverlap ? buf.slice(-OVERLAP_SENTENCES) : [];
    bufSection = section;
  };
  for (const line of body.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const h = heading(line);
    if (h !== null) {
      if (words(buf.join(" ")) >= TARGET_WORDS / 2) flush(false);
      section = h;
      if (!buf.length) bufSection = section;
      else buf.push(line.endsWith(":") ? line : `${h}:`);
      continue;
    }
    if (!buf.length) bufSection = section;
    for (const s of sentences(line)) {
      buf.push(s);
      if (words(buf.join(" ")) >= TARGET_WORDS) flush(true);
    }
  }
  flush(false);
  return out.filter((c, i) => i === 0 || words(c.text) > 25);
}

/** A short line without a full stop reads as a section heading in the transcripts. */
const transcriptHeading = (line: string) => (line.split(/\s+/).length <= 10 && !/[.?!]$/.test(line) ? line.replace(/:$/, "") : null);

export function chunkTranscript(lecture: Lecture, body: string): Chunk[] {
  const pad = String(lecture.lecture).padStart(2, "0");
  return chunkBody(lecture, body, transcriptHeading, (i) => `L${pad}-t-${String(i).padStart(3, "0")}`);
}

// ---------- PDFs ----------

async function pdfPages(file: string): Promise<string[]> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(file)));
  const { text } = await extractText(pdf, { mergePages: false });
  return (text as string[]).map((t) => t.replace(/\s+/g, " ").trim());
}

/** Slide decks and tutorial sheets: one chunk per page (short pages merged); kind follows the source. */
export async function chunkSlides(file: string, src: Source): Promise<Chunk[]> {
  const kind: ChunkKind = src.kind === "tutorial" ? "tutorial" : "slides";
  const pages = await pdfPages(file);
  const out: Chunk[] = [];
  let acc = "";
  let firstPage = 1;
  pages.forEach((t, i) => {
    if (!acc) firstPage = i + 1;
    acc = acc ? `${acc} ${t}` : t;
    if (words(acc) >= 40 || i === pages.length - 1) {
      if (words(acc) >= 8) {
        out.push({ id: `${src.key}-p${firstPage}`, source: src.key, kind, lecture: src.lecture, title: src.title, section: null, page: firstPage, text: acc.split(/\s+/).slice(0, 220).join(" "), weight: 1, paper: null, image: null });
      }
      acc = "";
    }
  });
  return out;
}

const ABSTRACT_START = /a\s?b\s?s\s?t\s?r\s?a\s?c\s?t\s*[—:.-]?\s*/i;
const ABSTRACT_END = /\b(?:Keywords|Key words|Index Terms|CCS Concepts|1\.?\s+Introduction|I\.\s+INTRODUCTION|Introduction\s)|[∗*]\s?Equal contribution/;

/** Abstract (one chunk, low weight) + body chunks (searched only when the paper is marked "discussed in detail"). */
export async function chunkPaper(file: string, src: Source): Promise<Chunk[]> {
  const pages = await pdfPages(file);
  const head = pages.slice(0, 2).join(" ");
  const start = ABSTRACT_START.exec(head);
  let abs = start ? head.slice(start.index + start[0].length) : head;
  const end = ABSTRACT_END.exec(abs);
  if (end && end.index > 200) abs = abs.slice(0, end.index);
  abs = abs.split(/\s+/).slice(0, 320).join(" ");
  const paper = src.key.slice(2);
  const base = { source: src.key, lecture: null, title: src.title, section: null, paper, image: null };
  const out: Chunk[] = [{ ...base, id: `${src.key}-abs`, kind: "abstract", page: 1, text: abs, weight: WEIGHT.abstract }];

  // Body: ~200-word chunks per page, up to the reference list.
  let stop = false;
  pages.forEach((t, i) => {
    if (stop) return;
    let text = t;
    const ref = i > pages.length / 3 ? /\b(?:References|REFERENCES|Bibliography)\b/.exec(text) : null;
    if (ref) {
      text = text.slice(0, ref.index);
      stop = true;
    }
    const ws = text.split(/\s+/).filter(Boolean);
    for (let k = 0, part = 1; k < ws.length; k += 200, part++) {
      const piece = ws.slice(k, k + 220).join(" ");
      if (words(piece) >= 30) out.push({ ...base, id: `${src.key}-p${i + 1}-${part}`, kind: "paper", page: i + 1, text: piece, weight: WEIGHT.paper });
    }
  });
  return out;
}

// ---------- Obsidian notes ----------

const IMAGE_EMBED = /!\[\[([^\]|#]+\.(?:png|jpe?g|gif|webp))(?:\|[^\]]*)?\]\]/gi;

/** Strip Obsidian syntax: frontmatter, comments, [[links|alias]], ==highlights==, callout markers, bold/italics marks. */
export function cleanObsidian(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .replace(/^﻿/, "")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/%%[\s\S]*?%%/g, "")
    .replace(/!\[\[[^\]]+\]\]/g, "") // other embeds (non-image) dropped
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]#]+)#([^\]]+)\]\]/g, "$1 $2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/^>\s*\[![^\]]+\][+-]?\s*/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^\s*[-*]\s+\[[ x]\]\s*/gim, "- ")
    .replace(/(^|\s)#([A-Za-z][\w/-]*)/g, "$1$2"); // inline #tags -> words (headings keep "# ")
}

const noteHeading = (line: string) => {
  const m = /^#{1,6}\s+(.*)$/.exec(line);
  return m ? m[1]!.replace(/[#*_`]/g, "").trim() || null : null;
};

export function chunkNote(raw: string, src: Source): { chunks: Chunk[]; images: ImageRef[] } {
  // Record image embeds with their section and surrounding text, then strip them.
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const images: ImageRef[] = [];
  let section: string | null = null;
  const plain = (s: string) => cleanObsidian(s).replace(IMAGE_EMBED, " ").replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  lines.forEach((line, i) => {
    const h = noteHeading(line.trim());
    if (h) section = h;
    for (const m of line.matchAll(IMAGE_EMBED)) {
      const before = plain(lines.slice(Math.max(0, i - 8), i).join("\n")).split(" ").slice(-60).join(" ");
      const after = plain(lines.slice(i + 1, i + 9).join("\n")).split(" ").slice(0, 60).join(" ");
      images.push({ file: m[1]!.trim(), source: src.key, noteTitle: src.title, section, before, after });
    }
  });
  const body = cleanObsidian(raw.replace(IMAGE_EMBED, ""));
  const chunks = chunkBody(src, body, noteHeading, (i) => `${src.key}-${String(i).padStart(3, "0")}`);
  return { chunks, images };
}

// ---------- everything ----------

export async function loadMaterial(courseDir: string): Promise<{ sources: Source[]; lectures: Lecture[]; chunks: Chunk[]; images: ImageRef[] }> {
  const ls = async (d: string, ext: RegExp) =>
    (await readdir(path.join(courseDir, d)).catch(() => [] as string[])).filter((f) => ext.test(f) && !/sample/i.test(f)).sort();

  const sources: Source[] = [];
  const chunks: Chunk[] = [];
  const images: ImageRef[] = [];

  for (const f of await ls("transcripts", /\.txt$/i)) {
    const { lecture, body } = parseTranscript(await readFile(path.join(courseDir, "transcripts", f), "utf8"), f);
    sources.push(lecture);
    chunks.push(...chunkTranscript(lecture, body));
  }
  for (const f of await ls("slides", /\.pdf$/i)) {
    const src: Source = { key: `S-${slug(f.replace(/\.pdf$/i, ""))}`, kind: "slides", title: titleFromFile(f), lecture: null, date: null, file: f };
    sources.push(src);
    chunks.push(...(await chunkSlides(path.join(courseDir, "slides", f), src)));
  }
  for (const f of await ls("tutorials", /\.pdf$/i)) {
    const src: Source = { key: `T-${slug(f.replace(/\.pdf$/i, ""))}`, kind: "tutorial", title: titleFromFile(f), lecture: null, date: null, file: f };
    sources.push(src);
    chunks.push(...(await chunkSlides(path.join(courseDir, "tutorials", f), src)));
  }
  for (const f of await ls("notes", /\.md$/i)) {
    const src: Source = { key: `N-${slug(f.replace(/\.md$/i, ""))}`, kind: "notes", title: f.replace(/\.md$/i, ""), lecture: null, date: null, file: f };
    const r = chunkNote(await readFile(path.join(courseDir, "notes", f), "utf8"), src);
    if (!r.chunks.length && !r.images.length) continue;
    sources.push(src);
    chunks.push(...r.chunks);
    images.push(...r.images);
  }
  for (const f of await ls("papers", /\.pdf$/i)) {
    const src: Source = { key: `P-${slug(f.replace(/\.pdf$/i, ""))}`, kind: "paper", title: titleFromFile(f), lecture: null, date: null, file: f };
    sources.push(src);
    chunks.push(...(await chunkPaper(path.join(courseDir, "papers", f), src)));
  }
  const lectures = sources.filter((s): s is Lecture => s.kind === "transcript").sort((a, b) => a.lecture - b.lecture);
  return { sources, lectures, chunks, images };
}

/** Citation label shown to the student. */
export function citeLabel(c: Pick<Chunk, "kind" | "lecture" | "title" | "page">): string {
  switch (c.kind) {
    case "transcript": {
      const t = c.title && c.title !== `Lecture ${c.lecture}` ? `: ${c.title}` : "";
      return `Lecture ${c.lecture}${t}`;
    }
    case "slides":
      return `${c.title} slides, p. ${c.page}`;
    case "tutorial":
      return `${c.title} tutorial, p. ${c.page}`;
    case "notes":
      return `Notes: ${c.title}`;
    case "image":
      return `Notes: ${c.title} (figure)`;
    case "abstract":
      return `Paper: ${c.title} (abstract)`;
    case "paper":
      return `Paper: ${c.title}, p. ${c.page}`;
  }
}
