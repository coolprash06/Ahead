// The resource manifest (server and scripts only): every indexed file and its chapter tags, in
// generated/<dir>.resources.json. Titles and tags only, no material text, so it can be committed and
// deployments get the same list. Tags are never stored in Qdrant: changing them re-indexes nothing.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChapterId } from "../course";
import { MATERIAL, type ResourceManifest } from "./courses";
import bundled from "./generated/intro-to-llms.resources.json";

const manifestFile = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "lib", "rag", "generated", `${MATERIAL.dir}.resources.json`);

// One job at a time per lock name, across every route bundle of this process.
const shared = globalThis as typeof globalThis & { aheadLocks?: Record<string, Promise<unknown>> };
export function exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (shared.aheadLocks ??= {});
  const run = (locks[name] ?? Promise.resolve()).then(fn);
  locks[name] = run.catch(() => {});
  return run;
}

async function read(): Promise<ResourceManifest> {
  try {
    return JSON.parse(await readFile(/*turbopackIgnore: true*/ manifestFile(), "utf8")) as ResourceManifest;
  } catch (err) {
    // Deployments don't ship src/: use the copy from the build.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return bundled as unknown as ResourceManifest;
    throw err;
  }
}

export const loadManifest = () => exclusive("manifest", read);

export function updateManifest(fn: (m: ResourceManifest) => ResourceManifest): Promise<ResourceManifest> {
  return exclusive("manifest", async () => {
    const next = fn(await read());
    const keys = new Set(next.sources.map((s) => s.key));
    const tags = Object.fromEntries(Object.entries(next.tags).filter(([k]) => keys.has(k)));
    const clean = { sources: next.sources, tags };
    await writeFile(/*turbopackIgnore: true*/ manifestFile(), JSON.stringify(clean, null, 2) + "\n");
    return clean;
  });
}

/** Source keys tagged with a chapter. */
export const sourcesInChapter = (m: ResourceManifest, chapter: ChapterId) => m.sources.filter((s) => m.tags[s.key]?.includes(chapter)).map((s) => s.key);
