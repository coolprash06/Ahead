// Indexing (server and scripts only): figure captions, chunks -> Qdrant points, and adding or removing
// ONE source without touching the rest. The ingest script and the upload route both use this.

import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChapterId } from "../course";
import { describeImage, isDailyQuotaMessage, RouteError, type StatusFn } from "../llm";
import { MATERIAL, type MaterialSource, type ResourceManifest, type Source } from "./courses";
import { exclusive, loadManifest, updateManifest } from "./manifest";
import { citeLabel, folderPath, loadSource, type Chunk, type ImageRef, type SourceRef } from "./material";
import { deletePoints, ensureIndexes, scrollAll, upsertTexts } from "./qdrant";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry through per-minute limits. The daily quota is thrown at once: waiting won't help. */
export async function patient<T>(label: string, fn: () => Promise<T>, log: StatusFn): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (i >= 5 || isDailyQuotaMessage(msg)) throw err;
      log(`${label}: ${msg.slice(0, 160)}; waiting 25s (rate limit)…`);
      await sleep(25_000);
    }
  }
}

const captionFile = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "courses", MATERIAL.dir, ".cache", "captions.json");

/** Figures -> chunks (caption + the text around it). Captions are cached by image hash; a failed one is skipped. */
export async function captionFigures(images: ImageRef[], sources: Source[], log: StatusFn): Promise<Chunk[]> {
  if (!images.length) return [];
  const cache: Record<string, string> = JSON.parse(await readFile(/*turbopackIgnore: true*/ captionFile(), "utf8").catch(() => "{}"));
  const out: Chunk[] = [];
  let made = 0;
  let failed = 0;
  let quota = false;
  for (const [i, ref] of images.entries()) {
    log(`Figures: ${i + 1} of ${images.length}…`);
    const src = sources.find((s) => s.key === ref.source)!;
    const img = ref.image;
    const name = "file" in img ? img.file : `p. ${img.page}`;
    const bytes = "file" in img ? await readFile(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ folderPath("notes"), img.file)).catch(() => null) : Buffer.from(img.png);
    if (!bytes) {
      failed++;
      log(`Figure ${name}: file not found in notes/, skipped`);
      continue;
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!cache[hash]) {
      if (quota) {
        failed++;
        continue;
      }
      const ext = "file" in img ? path.extname(img.file).slice(1).toLowerCase().replace("jpg", "jpeg") : "png";
      const from = src.kind === "slides" ? `the slides of a university "${MATERIAL.title}" course (deck` : `a student's notes for a university "${MATERIAL.title}" course (note`;
      try {
        const caption = await patient(
          `Figure ${name}`,
          () =>
            describeImage(
              `data:image/${ext};base64,${bytes.toString("base64")}`,
              `This image is from ${from}: "${src.title}"${ref.section ? `, section "${ref.section}"` : ""}). ` +
                "Describe it in detail for someone who cannot see it: what kind of figure it is (diagram, slide, chart, table, equation, screenshot), " +
                "ALL readable text, labels and formulas, and how the parts connect (arrows, flow, layers). Then one sentence on the concept it illustrates. " +
                "Plain text, no preamble, at most 200 words.",
            ),
          log,
        );
        if (!caption) throw new Error("empty caption");
        cache[hash] = caption.replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();
        made++;
        await mkdir(/*turbopackIgnore: true*/ path.dirname(captionFile()), { recursive: true });
        await writeFile(/*turbopackIgnore: true*/ captionFile(), JSON.stringify(cache, null, 2) + "\n");
      } catch (err) {
        failed++;
        const msg = err instanceof Error ? err.message : "error";
        quota = isDailyQuotaMessage(msg);
        console.warn(`Figure ${name}: caption failed (${msg.slice(0, 80)}), skipped`);
        continue;
      }
    }
    const n = out.filter((c) => c.source === ref.source).length + 1;
    out.push({
      id: `${ref.source}-img${n}`,
      source: ref.source,
      kind: "image",
      lecture: null,
      title: src.title,
      section: ref.section,
      page: "file" in img ? null : img.page,
      text: `Figure: ${cache[hash]}\nContext from the ${"file" in img ? "note" : "page"}: ${ref.before} [figure] ${ref.after}`.slice(0, 2200),
      paper: null,
      image: "file" in img ? img.file : null,
    });
  }
  log(`Figures: ${out.length} of ${images.length} indexed (${made} new captions, ${failed} skipped)`);
  return out;
}

/** Chunks -> Qdrant points with ids from `firstId` up (id order = reading order). */
export function toPoints(chunks: Chunk[], firstId: number, topicsOf: (chunkId: string) => string[] = () => []) {
  return chunks.map((c, i) => ({
    id: firstId + i,
    // Heading helps both BM25 and the dense model place the chunk.
    text: `${c.title}${c.section ? ` - ${c.section}` : ""}\n${c.text}`,
    payload: { ...c, cite: citeLabel(c), topics: topicsOf(c.id) },
  }));
}

/** Manifest entry of a source, from its chunks. */
export function sourceEntry(source: Source, chunks: Chunk[]): MaterialSource {
  const own = chunks.filter((c) => c.source === source.key);
  const figures = own.filter((c) => c.kind === "image").length;
  return { ...source, chunks: own.length, ...(figures ? { figures } : {}) };
}

/**
 * Read, chunk and index one source, then list it in the manifest. Everything else in the collection stays as it is,
 * and nothing is left behind on failure. Re-running it for the same source replaces its points.
 * `chapters`: tags to save if the source has none yet (null = leave untagged).
 * The topic map isn't re-derived, so these chunks carry no topic names until the next full `npm run ingest`.
 */
export function indexSource(ref: SourceRef, chapters: ChapterId[] | null, log: StatusFn): Promise<{ key: string; manifest: ResourceManifest }> {
  return exclusive("index", async () => {
    log("Reading the file…");
    const { source, chunks: text, images } = await loadSource(ref);
    if (!text.length) throw new RouteError("No readable text found in this file. A scanned PDF needs OCR first.", 422);
    const { key } = source;
    const clash = (await loadManifest()).sources.find((s) => s.key === key && s.file !== source.file);
    if (clash) throw new RouteError(`"${clash.title}" (${clash.file}) already uses this ${source.kind === "transcript" ? "lecture number" : "name"}. Rename the file or delete the other one first.`, 409);

    const chunks = [...text, ...(await captionFigures(images, [source], log))];
    const { collection } = MATERIAL;
    log("Preparing the search index…");
    await ensureIndexes(collection);
    const all = await scrollAll<{ source: string }>(collection, ["source"]);
    const old = all.filter((p) => p.payload.source === key).map((p) => p.id);
    const points = toPoints(chunks, all.reduce((max, p) => Math.max(max, p.id), 0) + 1);
    let manifest: ResourceManifest;
    try {
      await upsertTexts(collection, points, (done) => log(`Indexing: ${done} of ${points.length} passages…`));
      manifest = await updateManifest((m) => {
        const entry = sourceEntry(source, chunks);
        const listed = m.sources.some((s) => s.key === key);
        return {
          sources: listed ? m.sources.map((s) => (s.key === key ? entry : s)) : [...m.sources, entry],
          tags: chapters && !m.tags[key] ? { ...m.tags, [key]: chapters } : m.tags,
        };
      });
    } catch (err) {
      await deletePoints(collection, points.map((p) => p.id)).catch(() => console.error(`Couldn't remove the half-indexed passages of ${key}; index or delete it again to clean up.`));
      throw err;
    }
    await deletePoints(collection, old);
    return { key, manifest };
  });
}

/** Remove a source: its Qdrant points, its file (unless another section of the same book uses it), its entry and its tags. */
export function removeSource(key: string): Promise<ResourceManifest> {
  return exclusive("index", async () => {
    const { sources } = await loadManifest();
    const src = sources.find((s) => s.key === key);
    if (!src) throw new RouteError("No such resource.", 404);
    // Listed without a filter, so it also works on a collection that has no index on `source` yet.
    const points = await scrollAll<{ source: string }>(MATERIAL.collection, ["source"]);
    await deletePoints(MATERIAL.collection, points.filter((p) => p.payload.source === key).map((p) => p.id));
    const sharedFile = sources.some((s) => s.key !== key && s.kind === src.kind && s.file === src.file);
    if (!sharedFile) await rm(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ folderPath(src.kind), path.basename(src.file)), { force: true });
    return updateManifest((m) => ({ ...m, sources: m.sources.filter((s) => s.key !== key) }));
  });
}
