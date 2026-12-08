// Resource previews (server only). The original file in data/ when it is there,
// otherwise the text indexed in Qdrant (data/ is gitignored, so deployments
// don't have it), otherwise "unavailable".
//
// The browser only ever sends a source key (looked up in the manifest) and, for
// notes, a figure name, which must be in the folder's listing: "../" can't work.

import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { MATERIAL, type MaterialSource } from "./courses";
import { loadManifest } from "./manifest";
import { folderPath, isPdf, parseTranscript } from "./material";
import type { MaterialPreview, PreviewBlock } from "./previewTypes";
import { isMissingIndex, scrollAll } from "./qdrant";

const IMAGE_TYPE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const findSource = async (key: string) => (await loadManifest()).sources.find((s) => s.key === key) ?? null;

/** Read a file that is listed in `dir` under exactly this name, refusing links that leave the folder. */
async function readListed(dir: string, name: string): Promise<Buffer | null> {
  try {
    if (!(await readdir(/*turbopackIgnore: true*/ dir)).includes(name)) return null;
    const root = await realpath(/*turbopackIgnore: true*/ dir);
    const file = await realpath(/*turbopackIgnore: true*/ path.join(root, name));
    return path.dirname(file) === root ? await readFile(/*turbopackIgnore: true*/ file) : null;
  } catch {
    return null;
  }
}

const readOriginal = (src: MaterialSource) => readListed(folderPath(src.kind), src.file);

/** Raw bytes for the browser: a PDF original, or (notes only) one figure. */
export async function readForBrowser(key: string, figure: string | null): Promise<{ bytes: Buffer; type: string } | null> {
  const src = await findSource(key);
  if (!src) return null;
  if (figure !== null) {
    const type = IMAGE_TYPE[path.extname(figure).toLowerCase()];
    if (src.kind !== "notes" || !type) return null;
    const bytes = await readListed(folderPath("notes"), figure);
    return bytes && { bytes, type };
  }
  if (!isPdf(src.file)) return null; // shown as text by previewMaterial()
  const bytes = await readOriginal(src);
  return bytes && { bytes, type: "application/pdf" };
}

/** Obsidian note -> markdown blocks and figures (keeps bold etc., unlike the ingest's cleanObsidian). */
function noteBlocks(raw: string): PreviewBlock[] {
  const md = raw
    .replace(/\r\n/g, "\n")
    .replace(/^﻿/, "")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/%%[\s\S]*?%%/g, "");
  return md
    .split(/(!\[\[[^\]]+\]\])/)
    .map((part): PreviewBlock => {
      const embed = /^!\[\[([^\]|#]+)[^\]]*\]\]$/.exec(part);
      if (embed) {
        const name = embed[1]!.trim();
        return IMAGE_TYPE[path.extname(name).toLowerCase()] ? { kind: "figure", text: name } : { kind: "text", text: "" };
      }
      const text = part
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
        .replace(/\[\[([^\]]+)\]\]/g, "$1")
        .replace(/==([^=]+)==/g, "$1")
        .replace(/^>\s*\[![^\]]+\][+-]?\s*/gm, "")
        .replace(/^>\s?/gm, "");
      return { kind: "markdown", text: text.trim() };
    })
    .filter((b) => b.text);
}

/** Neighbouring chunks repeat a sentence (or ~20 words): drop the part of `next` that `prev` already ended with. */
function withoutOverlap(prev: string, next: string): string {
  for (let n = Math.min(prev.length, next.length, 1500); n >= 20; n--) {
    if (prev.endsWith(next.slice(0, n))) return next.slice(n).trim();
  }
  return next;
}

interface IndexedChunk {
  kind: string;
  section: string | null;
  page: number | null;
  pageLabel?: string | null;
  text: string;
}

async function indexedBlocks(src: MaterialSource): Promise<PreviewBlock[]> {
  const points = await scrollAll<IndexedChunk>(MATERIAL.collection, ["kind", "section", "page", "pageLabel", "text"], src.key);
  const out: PreviewBlock[] = [];
  let prev: IndexedChunk | null = null;
  let lastLabel: string | null = null;
  for (const { payload: c } of points) {
    const text = prev && prev.kind === c.kind ? withoutOverlap(prev.text, c.text) : c.text;
    const label = c.kind === "abstract" ? "Abstract" : c.kind === "image" ? "Figure description" : c.page ? `Page ${c.pageLabel ?? c.page}` : c.section;
    // Figure chunks also carry the note text around the image, which the note's own chunks already show.
    const shown = c.kind === "image" ? text.replace(/^Figure:\s*/, "").split(/\nContext from the (?:note|page):/)[0]! : text;
    if (shown) out.push({ kind: "text", text: shown, label: label === lastLabel && c.kind !== "image" ? null : label });
    lastLabel = label;
    prev = c;
  }
  return out;
}

/** null = no such resource. */
export async function previewMaterial(key: string): Promise<MaterialPreview | null> {
  const src = await findSource(key);
  if (!src) return null;

  const original = await readOriginal(src);
  if (original) {
    if (isPdf(src.file)) return { mode: "pdf", url: `/api/material/${encodeURIComponent(src.key)}/file` };
    if (src.kind === "notes") return { mode: "original", blocks: noteBlocks(original.toString("utf8")) };
    const { body } = parseTranscript(original.toString("utf8"), "");
    const paras = body.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    return { mode: "original", blocks: paras.map((text) => ({ kind: "text", text })) };
  }

  try {
    const blocks = await indexedBlocks(src);
    if (blocks.length) return { mode: "indexed", blocks };
    return { mode: "unavailable", reason: "The search index has no text for it either." };
  } catch (err) {
    console.error("[material preview]", err);
    return {
      mode: "unavailable",
      reason: isMissingIndex(err) ? "The search index isn't set up for single files yet: run `npm run index-fields` once." : "Its indexed text couldn't be loaded right now.",
    };
  }
}
