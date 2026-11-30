// Course material -> citeable chunks (used by the ingest script, Node only).
//
// Transcripts: data/courses/<dir>/transcripts/lecture-NN.txt
//   Lecture: N
//   Date: YYYY-MM-DD
//   Title: ...
//   ---
//   <transcript, no timestamps>
// A missing header falls back to the number in the filename and "Lecture N".
//
// Slides / notes: data/courses/<dir>/slides/lecture-NN*.pdf (one chunk per
// page, short pages merged), cited as "Lecture N slides, p. X".

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export interface Lecture {
  n: number;
  date: string | null;
  title: string;
  file: string;
}

export interface Chunk {
  /** Stable id within the course, e.g. "L01-t-007" / "L02-s-p12". */
  id: string;
  lecture: number;
  lectureTitle: string;
  kind: "transcript" | "slides";
  /** Section heading the chunk sits under (short heading lines in the transcript). */
  section: string | null;
  /** Slide page, for slides. */
  page: number | null;
  text: string;
}

const TARGET_WORDS = 150;
const OVERLAP_SENTENCES = 1;

export function parseTranscript(raw: string, file: string): { lecture: Lecture; body: string } {
  const text = raw.replace(/\r\n/g, "\n").replace(/^﻿/, "");
  const fromName = Number(/(\d+)/.exec(path.basename(file))?.[1] ?? 0);
  const sep = /^---\s*$/m.exec(text);
  let head = sep ? text.slice(0, sep.index) : "";
  let body = sep ? text.slice(sep.index + sep[0].length) : text;
  if (!sep) {
    // Tolerate a header without the --- line: leading "Lecture:/Date:/Title:" lines.
    const m = /^(?:\s*(?:Lecture|Date|Title):[^\n]*\n)+/i.exec(text);
    if (m) {
      head = m[0];
      body = text.slice(m[0].length);
    }
  }
  const field = (k: string) => new RegExp(`^\\s*${k}:[ \\t]*(\\S[^\\n]*)$`, "mi").exec(head)?.[1]?.trim() ?? null;
  const n = Number(field("Lecture")) || fromName;
  return {
    lecture: { n, date: field("Date"), title: field("Title") ?? `Lecture ${n}`, file: path.basename(file) },
    body,
  };
}

/** A short line without a full stop reads as a section heading in these notes. */
function isHeading(line: string): boolean {
  const words = line.split(/\s+/).length;
  return words <= 10 && !/[.?!]$/.test(line.trim());
}

function sentences(p: string): string[] {
  return p.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [p];
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

export function chunkTranscript(lecture: Lecture, body: string): Chunk[] {
  const out: Chunk[] = [];
  let section: string | null = null;
  let buf: string[] = [];
  let bufSection: string | null = null;
  const flush = (keepOverlap: boolean) => {
    if (!buf.length) return;
    out.push({
      id: `L${String(lecture.n).padStart(2, "0")}-t-${String(out.length).padStart(3, "0")}`,
      lecture: lecture.n,
      lectureTitle: lecture.title,
      kind: "transcript",
      section: bufSection,
      page: null,
      text: buf.join(" "),
    });
    buf = keepOverlap ? buf.slice(-OVERLAP_SENTENCES) : [];
    bufSection = section;
  };
  for (const line of body.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (isHeading(line)) {
      // A new section starts a new chunk once the current one has some substance.
      if (words(buf.join(" ")) >= TARGET_WORDS / 2) flush(false);
      section = line.replace(/:$/, "");
      if (!buf.length) bufSection = section;
      else buf.push(line.endsWith(":") ? line : `${line}:`);
      continue;
    }
    if (!buf.length) bufSection = section;
    for (const s of sentences(line)) {
      buf.push(s);
      if (words(buf.join(" ")) >= TARGET_WORDS) flush(true);
    }
  }
  flush(false);
  // Drop overlap-only tails.
  return out.filter((c, i) => i === 0 || words(c.text) > 25);
}

export async function chunkSlides(file: string, lecture: Pick<Lecture, "n" | "title">): Promise<Chunk[]> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(file)));
  const { text } = await extractText(pdf, { mergePages: false });
  const out: Chunk[] = [];
  let acc = "";
  let firstPage = 1;
  (text as string[]).forEach((pageText, i) => {
    const t = pageText.replace(/\s+/g, " ").trim();
    if (!acc) firstPage = i + 1;
    acc = acc ? `${acc} ${t}` : t;
    if (words(acc) >= 40 || i === text.length - 1) {
      if (words(acc) >= 8) {
        out.push({
          id: `L${String(lecture.n).padStart(2, "0")}-s-p${firstPage}`,
          lecture: lecture.n,
          lectureTitle: lecture.title,
          kind: "slides",
          section: null,
          page: firstPage,
          text: acc.split(/\s+/).slice(0, 220).join(" "),
        });
      }
      acc = "";
    }
  });
  return out;
}

/** Read every transcript and slide deck for a course folder. */
export async function loadMaterial(courseDir: string): Promise<{ lectures: Lecture[]; chunks: Chunk[] }> {
  const tdir = path.join(courseDir, "transcripts");
  const sdir = path.join(courseDir, "slides");
  const ls = async (d: string, ext: string) => (await readdir(d).catch(() => [] as string[])).filter((f) => f.toLowerCase().endsWith(ext)).sort();

  const lectures: Lecture[] = [];
  const chunks: Chunk[] = [];
  for (const f of await ls(tdir, ".txt")) {
    if (/sample/i.test(f)) continue; // README sample, not course material
    const { lecture, body } = parseTranscript(await readFile(path.join(tdir, f), "utf8"), f);
    lectures.push(lecture);
    chunks.push(...chunkTranscript(lecture, body));
  }
  for (const f of await ls(sdir, ".pdf")) {
    const n = Number(/(\d+)/.exec(f)?.[1] ?? 0);
    let lec = lectures.find((l) => l.n === n);
    if (!lec) {
      lec = { n, date: null, title: `Lecture ${n}`, file: f };
      lectures.push(lec);
    }
    chunks.push(...(await chunkSlides(path.join(sdir, f), lec)));
  }
  lectures.sort((a, b) => a.n - b.n);
  return { lectures, chunks };
}

/** "Lecture 3: Attention" / "Lecture 3 slides, p. 12: Attention" */
export function citeLabel(c: Pick<Chunk, "lecture" | "lectureTitle" | "kind" | "page">): string {
  const t = c.lectureTitle && c.lectureTitle !== `Lecture ${c.lecture}` ? `: ${c.lectureTitle}` : "";
  return c.kind === "slides" ? `Lecture ${c.lecture} slides, p. ${c.page}${t}` : `Lecture ${c.lecture}${t}`;
}
