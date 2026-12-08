// The resource list and its chapter tags (rag/manifest.ts).
//   GET                                 -> Resources (the list, the tags, and whether this server may change them)
//   POST   form: file, kind, chapters, pages, captions -> NDJSON progress, then { key, resources }
//   PATCH  { tags?: { key: chapters }, papers?: { key: "course" | "other" } } -> Resources (only the listed keys change)
//   DELETE { key }                      -> Resources (file, Qdrant points and tags are gone)
// Everything but GET works only when Ahead runs locally (lib/local.ts).

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { connection } from "next/server";
import { z } from "zod";
import { CHAPTER_IDS } from "@/lib/course";
import { RouteError, statusStream } from "@/lib/llm";
import { refuseChange, uploadsEnabled } from "@/lib/local";
import { PAPER_TYPES, type PageRange, type PaperType, type ResourceManifest, type SourceKind } from "@/lib/rag/courses";
import { indexSource, removeSource } from "@/lib/rag/indexing";
import { loadManifest, updateManifest } from "@/lib/rag/manifest";
import { FOLDERS, folderPath, isPdf, slug } from "@/lib/rag/material";
import { parsePages } from "@/lib/rag/textbook";
import { MAX_UPLOAD_MB, UPLOAD_KINDS, type Resources } from "@/lib/resources";

const respond = (m: ResourceManifest): Resources => ({ ...m, editable: uploadsEnabled() });
const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** Message for the student: our own errors as they are, Qdrant's with a hint. */
function explain(err: unknown): RouteError {
  if (err instanceof RouteError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[resources]", msg);
  if (/^(Qdrant|QDRANT|fetch failed)/.test(msg)) return new RouteError(`The search index couldn't be updated. ${msg}`, 502);
  return new RouteError(msg, 500);
}

export async function GET() {
  await connection(); // the manifest changes while the server runs
  return Response.json(respond(await loadManifest()));
}

const Chapters = z.array(z.enum(CHAPTER_IDS)).transform((list) => CHAPTER_IDS.filter((c) => list.includes(c)));
const Upload = z.object({
  file: z.instanceof(File),
  kind: z.enum(UPLOAD_KINDS),
  chapters: z.string().transform((s, ctx) => {
    const parsed = Chapters.safeParse(s.split(",").filter(Boolean));
    if (parsed.success) return parsed.data;
    ctx.addIssue({ code: "custom", message: "Unknown chapter." });
    return z.NEVER;
  }),
  pages: z.string().max(200),
  captions: z.enum(["0", "1"]),
});

export async function POST(request: Request) {
  const refused = refuseChange(request);
  if (refused) return refused;
  const form = await request.formData().catch(() => null);
  const parsed = Upload.safeParse(form && Object.fromEntries(form));
  if (!parsed.success) return bad("Pick a file and a type.");
  const { file, chapters, captions } = parsed.data;
  const paperType: PaperType | undefined = parsed.data.kind === "course-paper" ? "course" : parsed.data.kind === "other-paper" ? "other" : undefined;
  const kind: SourceKind = parsed.data.kind === "course-paper" || parsed.data.kind === "other-paper" ? "paper" : parsed.data.kind;

  // Keep the student's file name (the title comes from it), minus anything that isn't safe in a path.
  const name = path.basename(file.name.replace(/\\/g, "/")).replace(/[^\p{L}\p{N} ._'()-]+/gu, "-").trim();
  const { ext, prefix } = FOLDERS[kind];
  if (!ext.test(name)) return bad(kind === "transcript" || kind === "notes" ? "This type takes a PDF, .txt or .md file." : "This type takes a PDF.");
  const base = name.replace(ext, "");
  if (!slug(base)) return bad("Give the file a name with letters or numbers in it.");
  if (name.length > 120) return bad("The file name is too long (120 characters at most).");
  if (!file.size) return bad("The file is empty.");
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return bad(`The file is too big (${MAX_UPLOAD_MB} MB at most).`);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (isPdf(name) ? !bytes.subarray(0, 1024).includes("%PDF-") : bytes.includes(0)) return bad(`This doesn't look like a real ${isPdf(name) ? "PDF" : "text"} file.`);
  let pages: PageRange[] | undefined;
  try {
    pages = kind === "textbook" ? parsePages(parsed.data.pages) : undefined;
  } catch (err) {
    return bad((err as Error).message);
  }
  if (kind === "transcript" && !/^\s*Lecture:[ \t]*[1-9]/im.test(isPdf(name) ? "" : bytes.toString("utf8").slice(0, 500)) && !Number(/\d+/.exec(name)?.[0])) {
    return bad("Put the lecture number in the file name, e.g. lecture-05.txt.");
  }
  const { sources } = await loadManifest();
  if (kind !== "transcript" && sources.some((s) => s.key === `${prefix}${slug(base)}`)) return bad("A resource with this name already exists. Delete it first, or rename the file.", 409);

  return statusStream(async (status) => {
    const target = path.join(/*turbopackIgnore: true*/ folderPath(kind), name);
    try {
      status("Saving the file…");
      await mkdir(/*turbopackIgnore: true*/ path.dirname(target), { recursive: true });
      await writeFile(/*turbopackIgnore: true*/ target, bytes, { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new RouteError(`${name} is already in the material folder. Delete or rename that file first.`, 409);
      throw explain(err);
    }
    try {
      const figures = kind === "slides" || kind === "notes" ? { captions: captions === "1" } : {};
      const { key, manifest } = await indexSource({ kind, file: name, pages, paperType, ...figures }, chapters.length ? chapters : null, status);
      return { key, resources: respond(manifest) };
    } catch (err) {
      // Not listed = not indexed: don't leave a file behind that a retry would trip over.
      if (!(await loadManifest()).sources.some((s) => s.kind === kind && s.file === name)) await rm(/*turbopackIgnore: true*/ target, { force: true });
      throw explain(err);
    }
  });
}

const Patch = z.object({ tags: z.record(z.string().max(80), Chapters).default({}), papers: z.record(z.string().max(80), z.enum(PAPER_TYPES)).default({}) });

export async function PATCH(request: Request) {
  const refused = refuseChange(request);
  if (refused) return refused;
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad("Bad request.");
  const { tags, papers } = parsed.data;
  return Response.json(
    respond(
      await updateManifest((m) => ({
        sources: m.sources.map((s) => (s.kind === "paper" && papers[s.key] ? { ...s, paperType: papers[s.key] } : s)),
        tags: { ...m.tags, ...tags },
      })),
    ),
  );
}

export async function DELETE(request: Request) {
  const refused = refuseChange(request);
  if (refused) return refused;
  const parsed = z.object({ key: z.string().max(80) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad("Bad request.");
  try {
    return Response.json(respond(await removeSource(parsed.data.key)));
  } catch (err) {
    const e = explain(err);
    return bad(e.message, e.status);
  }
}
