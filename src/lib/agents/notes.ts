// The session's notes as Markdown and as a PDF, plus the in-memory store they are downloaded from.
// Like the sessions themselves, exports are never written to disk: they are gone when the server restarts.

import { PDFDocument, StandardFonts, type PDFFont, rgb } from "pdf-lib";
import { COURSE } from "../course";
import type { Evidence, ExportFile, FeedItem, Plan } from "./types";

export function notesMarkdown(title: string, feed: FeedItem[], evidence: Evidence[], plan: Plan | null): string {
  const used = new Set<number>();
  const cite = (ns: number[]) => {
    ns.forEach((n) => used.add(n));
    return ns.map((n) => `[${n}]`).join("");
  };
  const body = feed.flatMap((f): string[] => {
    if (f.kind === "section") {
      cite(f.citations);
      const clash = f.conflicts.map((c) => `**Sources disagree on ${c.topic}:** ${c.aClaim} ${cite([c.a])} but ${c.bClaim} ${cite([c.b])}${c.choice === "a" || c.choice === "b" ? `. You chose to follow [${c[c.choice]}].` : ""}`);
      return [`## ${f.title}`, f.markdown, ...clash];
    }
    if (f.kind === "check" && f.check.verdict !== "not_confirmed") {
      cite(f.check.citations);
      return [`## Checked: ${f.check.claim}`, `**${f.check.verdict === "supported" ? "Confirmed" : "Not true"}.** ${f.check.statement}`];
    }
    // What to add to one's own notes.
    if (f.kind === "class" && f.report.gaps.length) return ["## Missing from my notes", f.report.gaps.map((g) => `- ${g.point} ${cite([g.n])}`).join("\n")];
    return [];
  });
  const sources = evidence.filter((e) => used.has(e.n)).map((e) => `- [${e.n}] ${e.label}${e.section ? `, ${e.section}` : ""}${e.url ? ` (${e.url})` : ""}`);
  return [`# ${title}`, `${COURSE.title}${plan ? `. Goal: ${plan.goal}` : ""}`, ...body, "## Sources", sources.join("\n") || "No sources were cited."].join("\n\n") + "\n";
}

const SWAPS: [RegExp, string][] = [
  [/[‐-‒−]/g, "-"],
  [/[  -  ]/g, " "],
  [/[​-‍﻿]/g, ""],
  [/→/g, "->"],
  [/←/g, "<-"],
  [/≤/g, "<="],
  [/≥/g, ">="],
  [/≈/g, "~"],
  [/≠/g, "!="],
  [/√/g, "sqrt"],
  [/∑/g, "sum"],
  [/∈/g, "in"],
  [/[✓✅]/g, "(yes)"],
];
const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma sigma tau upsilon phi chi psi omega".split(" ");

/** The built-in PDF fonts only have Western European characters: spell out common symbols, "?" for the rest. */
function printable(text: string, font: PDFFont): string {
  let s = text.replace(/[α-ω]/g, (c) => GREEK[c.charCodeAt(0) - 0x3b1]!);
  for (const [from, to] of SWAPS) s = s.replace(from, to);
  const known = new Set(font.getCharacterSet());
  return [...s].map((c) => (known.has(c.codePointAt(0)!) ? c : "?")).join("");
}

const PAGE = { width: 595, height: 842, margin: 56 };

export async function notesPdf(title: string, markdown: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const fonts = { body: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold), code: await doc.embedFont(StandardFonts.Courier) };
  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;

  const write = (text: string, o: { size: number; base: keyof typeof fonts; indent?: number; marker?: string }) => {
    const left = PAGE.margin + (o.indent ?? 0);
    const width = PAGE.width - PAGE.margin - left;
    const height = o.size * 1.4;
    const newLine = () => {
      y -= height;
      if (y < PAGE.margin) {
        page = doc.addPage([PAGE.width, PAGE.height]);
        y = PAGE.height - PAGE.margin - height;
      }
    };
    // **bold** runs, split into words so lines can wrap; a word longer than a line is cut.
    const words = text.split(/(\*\*[^*]+\*\*)/g).flatMap((run) => {
      const bold = /^\*\*[^*]+\*\*$/.test(run);
      const font = o.base === "body" && bold ? fonts.bold : fonts[o.base];
      const clean = printable(o.base === "code" ? run : run.replace(/\*\*|`/g, ""), font);
      return clean.split(/(\s+)/).filter(Boolean).flatMap((w) => {
        const max = Math.max(1, Math.floor((width / font.widthOfTextAtSize(w, o.size)) * w.length));
        return w.length <= max ? [{ w, font }] : (w.match(new RegExp(`.{1,${max}}`, "g")) ?? []).map((part) => ({ w: part, font }));
      });
    });
    newLine();
    if (o.marker) page.drawText(printable(o.marker, fonts.body), { x: left - 14, y, size: o.size, font: fonts.body });
    let x = left;
    for (const { w, font } of words) {
      const span = font.widthOfTextAtSize(w, o.size);
      if (x > left && x + span > left + width && w.trim()) {
        newLine();
        x = left;
      }
      if (x === left && !w.trim() && o.base !== "code") continue;
      page.drawText(w, { x, y, size: o.size, font, color: rgb(0.1, 0.1, 0.1) });
      x += span;
    }
  };

  let code = false;
  for (const line of markdown.replace(/\r/g, "").replace(/\t/g, "  ").split("\n")) {
    if (/^\s*```/.test(line)) code = !code;
    else if (code) write(line || " ", { size: 9, base: "code", indent: 10 });
    else if (!line.trim()) y -= 6;
    else {
      const head = /^(#+)\s+(.*)/.exec(line);
      const item = /^(\s*)([-*]|\d+[.)])\s+(.*)/.exec(line);
      if (head) {
        y -= 6;
        write(head[2]!, { size: head[1]!.length === 1 ? 18 : head[1]!.length === 2 ? 14 : 12, base: "bold" });
      } else if (item) write(item[3]!, { size: 11, base: "body", indent: 16 + Math.min(40, item[1]!.length * 6), marker: /\d/.test(item[2]!) ? item[2] : "•" });
      else write(line, { size: 11, base: "body" });
    }
  }
  return doc.save();
}

// ---------- downloads ----------

interface StoredFile extends ExportFile {
  type: string;
  data: Uint8Array;
}
const MAX_FILES = 50;
const shared = globalThis as typeof globalThis & { aheadExports?: Map<string, StoredFile> };
const files = () => (shared.aheadExports ??= new Map());

export function storeFile(name: string, type: string, data: Uint8Array): ExportFile {
  const id = crypto.randomUUID();
  files().set(id, { id, name, bytes: data.byteLength, type, data });
  if (files().size > MAX_FILES) files().delete(files().keys().next().value!);
  return { id, name, bytes: data.byteLength };
}
export const readFileById = (id: string) => files().get(id) ?? null;
