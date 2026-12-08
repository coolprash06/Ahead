// Course material -> citeable chunks (Node only; used by the ingest script and by uploads, through indexing.ts).
//
// data/courses/<dir>/
//   transcripts/lecture-NN.txt   (or .md, .pdf) header "Lecture:/Date:/Title:/---" (optional); cited "Lecture N: Title"
//   slides/*.pdf                 any name; one chunk per page (short pages merged); cited "<file title> slides, p. X"
//   tutorials/*.pdf              tutorial sheets, treated like slides; cited "<file title> tutorial, p. X"
//   notes/*.md                   (or .txt; .pdf is chunked like a textbook) Obsidian notes; frontmatter + [[links]] stripped; cited "Notes: <note title>"
//                                ![[image.png]] embeds are returned as ImageRefs (captioned at ingest)
//   papers/*.pdf                 research papers: the ABSTRACT is one chunk; the body is indexed too
//                                but only searched for course papers and papers marked "discussed in detail in class"
// data/textbook/*.pdf            only the page ranges listed in the manifest; cited "Textbook: <title>, p. <printed page>"

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { MATERIAL, type PageRange, type ResourceManifest, type Source, type SourceKind } from "./courses";

export type ChunkKind = "transcript" | "slides" | "tutorial" | "notes" | "image" | "textbook" | "abstract" | "paper";

/** Where each kind of file lives under data/, which extensions it accepts, and its key prefix. */
export const FOLDERS: Record<SourceKind, { dir: string; ext: RegExp; prefix: string }> = {
  transcript: { dir: `courses/${MATERIAL.dir}/transcripts`, ext: /\.(txt|md|pdf)$/i, prefix: "L" },
  slides: { dir: `courses/${MATERIAL.dir}/slides`, ext: /\.pdf$/i, prefix: "S-" },
  tutorial: { dir: `courses/${MATERIAL.dir}/tutorials`, ext: /\.pdf$/i, prefix: "T-" },
  notes: { dir: `courses/${MATERIAL.dir}/notes`, ext: /\.(md|txt|pdf)$/i, prefix: "N-" },
  textbook: { dir: "textbook", ext: /\.pdf$/i, prefix: "B-" },
  paper: { dir: `courses/${MATERIAL.dir}/papers`, ext: /\.pdf$/i, prefix: "P-" },
};
export const folderPath = (kind: SourceKind) => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", FOLDERS[kind].dir);
export const isPdf = (file: string) => /\.pdf$/i.test(file);

type Lecture = Source & { lecture: number };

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
  /** PDF page (what the viewer opens). */
  page: number | null;
  /** Page number printed in the book, when the PDF has page labels. */
  pageLabel?: string | null;
  text: string;
  /** Paper slug (abstract + body chunks), for the "discussed in detail" filter. */
  paper: string | null;
  /** Image file name (notes/), for image-caption chunks. */
  image: string | null;
}

export interface ImageRef {
  /** Image file in notes/, or the picture itself when it came out of a PDF. */
  image: { file: string } | { png: Uint8Array; page: number };
  source: string;
  section: string | null;
  /** ~60 words of text before and after the figure (PDFs: the page's text in `before`). */
  before: string;
  after: string;
}

const TARGET_WORDS = 150;
const OVERLAP_SENTENCES = 1;

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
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
    out.push({ id: idOf(out.length), source: src.key, kind: src.kind === "notes" ? "notes" : "transcript", lecture: src.lecture, title: src.title, section: bufSection, page: null, text: buf.join(" "), paper: null, image: null });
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
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(/*turbopackIgnore: true*/ file)));
  const { text } = await extractText(pdf, { mergePages: false });
  return (text as string[]).map((t) => t.replace(/\s+/g, " ").trim());
}

/** Slide decks and tutorial sheets: one chunk per page (short pages merged); kind follows the source. */
async function chunkSlides(file: string, src: Source): Promise<Chunk[]> {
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
        out.push({ id: `${src.key}-p${firstPage}`, source: src.key, kind, lecture: src.lecture, title: src.title, section: null, page: firstPage, text: acc.split(/\s+/).slice(0, 220).join(" "), paper: null, image: null });
      }
      acc = "";
    }
  });
  return out;
}

/** Running headers/footers ("RAG | 257", "260 | Chapter 6: RAG and Agents", a bare page number). */
const RUNNING_LINE = /^(?:\d+|[ivxlc]+|\d+ \| .+|.+ \| \d+)$/i;
const MAX_SENTENCE_WORDS = 200;

/**
 * Long PDFs read as running text (textbooks, PDF notes): sentence chunks of ~150 words with 1-sentence overlap that
 * may run over a page break, each with the page it starts on. Sections come from the PDF's outline.
 */
async function chunkPages(file: string, src: Source): Promise<Chunk[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(/*turbopackIgnore: true*/ file)));
  const ranges: PageRange[] = src.pages ?? [[1, pdf.numPages]];
  const beyond = ranges.find(([, to]) => to > pdf.numPages);
  if (beyond) throw new Error(`Pages ${beyond.join("-")} don't exist: this PDF has ${pdf.numPages} pages.`);
  const labels = await pdf.getPageLabels();

  type Outline = NonNullable<Awaited<ReturnType<typeof pdf.getOutline>>>;
  const headings: { title: string; page: number }[] = [];
  const walk = async (items: Outline) => {
    for (const it of items) {
      const dest = typeof it.dest === "string" ? await pdf.getDestination(it.dest) : it.dest;
      const page = dest?.[0] && typeof dest[0] === "object" ? await pdf.getPageIndex(dest[0]).catch(() => -1) : -1;
      if (page >= 0) headings.push({ title: it.title.replace(/^Chapter \d+\.\s*/, "").trim(), page: page + 1 });
      await walk(it.items as Outline);
    }
  };
  await walk((await pdf.getOutline()) ?? []);

  const out: Chunk[] = [];
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const [from, to] of ranges) {
    let section = headings.filter((h) => h.page < from).at(-1)?.title ?? null;
    let buf: { text: string; page: number }[] = [];
    let overlap = 0; // sentences at the start of buf that the previous chunk already has
    const size = () => words(buf.map((b) => b.text).join(" "));
    const flush = (keepOverlap: boolean) => {
      const text = buf.map((b) => b.text).join(" ");
      if (buf.length > overlap && words(text) > 25) {
        const page = buf[overlap]!.page;
        out.push({
          id: `${src.key}-${String(out.length).padStart(3, "0")}`,
          source: src.key,
          kind: src.kind === "textbook" ? "textbook" : "notes",
          lecture: null,
          title: src.title,
          section,
          page,
          pageLabel: labels?.[page - 1] ?? null,
          text,
          paper: null,
          image: null,
        });
      }
      buf = keepOverlap ? buf.slice(-OVERLAP_SENTENCES) : [];
      overlap = buf.length;
    };
    for (let page = from; page <= to; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      const lines = content.items
        .map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : "") : ""))
        .join("")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length && RUNNING_LINE.test(lines[0]!)) lines.shift();
      if (lines.length && RUNNING_LINE.test(lines.at(-1)!)) lines.pop();

      // Line where each of the page's headings starts (a long heading can wrap: its first line is enough).
      const starts = headings
        .filter((h) => h.page === page)
        .map((h) => ({ title: h.title, line: Math.max(0, lines.findIndex((l) => squash(l) === squash(h.title) || (l.length >= 12 && !!squash(l) && squash(h.title).startsWith(squash(l))))) }));
      const cuts = [...new Set([0, ...starts.map((s) => s.line)])].sort((a, b) => a - b);
      for (const [i, cut] of cuts.entries()) {
        const here = starts.filter((s) => s.line === cut).at(-1);
        if (here) {
          if (size() >= TARGET_WORDS / 2) flush(false);
          section = here.title;
        }
        const text = lines
          .slice(cut, cuts[i + 1])
          .join("\n")
          .replace(/[\u2010\u00ad]\n/g, "")
          .replace(/\s+/g, " ")
          .trim();
        for (const s of text.split(/(?<=[.!?]["'”’)\]]*)\s+(?=["'“‘(\[]?[\p{Lu}\d•])/u)) {
          const ws = s.split(" ").filter(Boolean);
          // Tables and code have no full stops: split them by length.
          for (let k = 0; k < ws.length; k += MAX_SENTENCE_WORDS) {
            buf.push({ text: ws.slice(k, k + MAX_SENTENCE_WORDS).join(" "), page });
            if (size() >= TARGET_WORDS) flush(ws.length <= TARGET_WORDS / 2);
          }
        }
      }
    }
    flush(false);
  }
  return out;
}

/** Smaller pictures are logos and icons; bigger files are over the vision model's upload limit. */
const FIGURE = { minWidth: 200, minHeight: 120, maxBytes: 2_800_000, maxPerFile: 40 };

/** Pictures in a PDF, for captioning. Repeated ones (slide backgrounds) are taken once. */
async function pdfFigures(file: string, src: Source): Promise<ImageRef[]> {
  const { extractImages, getDocumentProxy } = await import("unpdf");
  const pages = await pdfPages(file);
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(/*turbopackIgnore: true*/ file)));
  const seen = new Set<string>();
  const out: ImageRef[] = [];
  for (let page = 1; page <= pdf.numPages && out.length < FIGURE.maxPerFile; page++) {
    for (const img of await extractImages(pdf, page, { format: "png" })) {
      if (img.width < FIGURE.minWidth || img.height < FIGURE.minHeight || img.data.length > FIGURE.maxBytes || out.length >= FIGURE.maxPerFile) continue;
      const hash = createHash("sha256").update(img.data).digest("hex");
      if (seen.has(hash)) continue;
      seen.add(hash);
      out.push({ image: { png: img.data, page }, source: src.key, section: null, before: pages[page - 1]!.split(" ").slice(0, 60).join(" "), after: "" });
    }
  }
  return out;
}

const ABSTRACT_START = /a\s?b\s?s\s?t\s?r\s?a\s?c\s?t\s*[—:.-]?\s*/i;
const ABSTRACT_END = /\b(?:Keywords|Key words|Index Terms|CCS Concepts|1\.?\s+Introduction|I\.\s+INTRODUCTION|Introduction\s)|[∗*]\s?Equal contribution/;

/** Abstract (one chunk) + body chunks (searched only for course papers and papers marked "discussed in detail"). */
async function chunkPaper(file: string, src: Source): Promise<Chunk[]> {
  const pages = await pdfPages(file);
  const head = pages.slice(0, 2).join(" ");
  const start = ABSTRACT_START.exec(head);
  let abs = start ? head.slice(start.index + start[0].length) : head;
  const end = ABSTRACT_END.exec(abs);
  if (end && end.index > 200) abs = abs.slice(0, end.index);
  abs = abs.split(/\s+/).slice(0, 320).join(" ");
  const paper = src.key.slice(2);
  const base = { source: src.key, lecture: null, title: src.title, section: null, paper, image: null };
  const out: Chunk[] = [{ ...base, id: `${src.key}-abs`, kind: "abstract", page: 1, text: abs }];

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
      if (words(piece) >= 30) out.push({ ...base, id: `${src.key}-p${i + 1}-${part}`, kind: "paper", page: i + 1, text: piece });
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
      images.push({ image: { file: m[1]!.trim() }, source: src.key, section, before, after });
    }
  });
  const body = cleanObsidian(raw.replace(IMAGE_EMBED, ""));
  const chunks = chunkBody(src, body, noteHeading, (i) => `${src.key}-${String(i).padStart(3, "0")}`);
  return { chunks, images };
}

// ---------- everything ----------

/** A file to read. Key and title normally come from its name; textbook sections bring their own. */
export type SourceRef = Pick<Source, "kind" | "file" | "pages" | "captions" | "paperType"> & Partial<Pick<Source, "key" | "title">>;

export interface LoadedSource {
  source: Source;
  chunks: Chunk[];
  images: ImageRef[];
}

/** One file -> its source and chunks (and the figures to caption). No network. */
export async function loadSource(ref: SourceRef): Promise<LoadedSource> {
  const { kind, file } = ref;
  const full = path.join(/*turbopackIgnore: true*/ folderPath(kind), file);
  const text = async () => (isPdf(file) ? (await pdfPages(full)).join("\n") : readFile(/*turbopackIgnore: true*/ full, "utf8"));
  if (kind === "transcript") {
    const { lecture, body } = parseTranscript(await text(), file);
    return { source: lecture, chunks: chunkTranscript(lecture, body), images: [] };
  }
  const base = file.replace(FOLDERS[kind].ext, "");
  const source: Source = {
    key: ref.key ?? `${FOLDERS[kind].prefix}${slug(base)}`,
    kind,
    title: ref.title ?? (kind === "notes" ? base : titleFromFile(file)),
    lecture: null,
    date: null,
    file,
    ...(ref.pages ? { pages: ref.pages } : {}),
    ...(ref.captions !== undefined ? { captions: ref.captions } : {}),
    ...(ref.paperType ? { paperType: ref.paperType } : {}),
  };
  if (kind === "notes" && !isPdf(file)) {
    const { chunks, images } = chunkNote(await text(), source);
    return { source, chunks, images: ref.captions === false ? [] : images };
  }
  const chunks = kind === "paper" ? await chunkPaper(full, source) : kind === "textbook" || kind === "notes" ? await chunkPages(full, source) : await chunkSlides(full, source);
  return { source, chunks, images: ref.captions && (kind === "slides" || kind === "notes") ? await pdfFigures(full, source) : [] };
}

/**
 * Everything in the course folders. Textbooks are only read if they were added before (`--textbook` or an upload):
 * which pages, the caption choice of uploaded files and the course/other split of papers come from the manifest.
 */
export async function loadMaterial(manifest: ResourceManifest): Promise<LoadedSource[]> {
  const out: LoadedSource[] = [];
  for (const kind of ["transcript", "slides", "tutorial", "notes", "paper"] as const) {
    const names = (await readdir(/*turbopackIgnore: true*/ folderPath(kind)).catch(() => [] as string[])).filter((f) => FOLDERS[kind].ext.test(f) && f !== "sample-lecture.txt").sort();
    for (const file of names) {
      const known = manifest.sources.find((s) => s.kind === kind && s.file === file);
      const loaded = await loadSource({ kind, file, captions: known?.captions, paperType: known?.paperType });
      if (loaded.chunks.length || loaded.images.length) out.push(loaded);
    }
  }
  for (const s of manifest.sources.filter((x) => x.kind === "textbook")) out.push(await loadSource(s));
  return out;
}

/** Citation label shown to the student. */
export function citeLabel(c: Pick<Chunk, "kind" | "lecture" | "title" | "page" | "pageLabel">): string {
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
      return `Notes: ${c.title}${c.page ? `, p. ${c.page}` : ""}`;
    case "image":
      return c.page ? `${c.title}, p. ${c.page} (figure)` : `Notes: ${c.title} (figure)`;
    case "textbook":
      return `Textbook: ${c.title}, p. ${c.pageLabel ?? c.page}`;
    case "abstract":
      return `Paper: ${c.title} (abstract)`;
    case "paper":
      return `Paper: ${c.title}, p. ${c.page}`;
  }
}
