// Qdrant Cloud over plain REST (server / scripts only: needs QDRANT_API_KEY).
// Embeddings are computed by Qdrant Cloud Inference, so there is no local
// model: points and queries are sent as text with a model name.
//   dense:  sentence-transformers/all-minilm-l6-v2 (384-d, cosine)
//   sparse: qdrant/bm25 (IDF modifier)
// Search = both, fused with reciprocal rank fusion (hybrid).

export const DENSE_MODEL = "sentence-transformers/all-minilm-l6-v2";
export const SPARSE_MODEL = "qdrant/bm25";

function env() {
  const url = process.env.QDRANT_URL?.replace(/\/$/, "");
  const key = process.env.QDRANT_API_KEY;
  if (!url || !key) throw new Error("QDRANT_URL / QDRANT_API_KEY are not set. Add them to .env.local.");
  return { url, key };
}

export async function qdrant<T = unknown>(method: string, p: string, body?: unknown): Promise<T> {
  const { url, key } = env();
  const res = await fetch(url + p, {
    method,
    headers: { "api-key": key, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { result?: T; status?: unknown };
  if (!res.ok) throw new Error(`Qdrant ${method} ${p.split("?")[0]} failed (${res.status}): ${JSON.stringify(json.status ?? "").slice(0, 200)}`);
  return json.result as T;
}

/** Keyword-indexed payload fields (Qdrant Cloud refuses filters on unindexed fields). */
export const INDEXED_FIELDS = ["course", "kind", "paper"] as const;

export async function ensureIndexes(name: string) {
  for (const field of INDEXED_FIELDS) {
    await qdrant("PUT", `/collections/${name}/index?wait=true`, { field_name: field, field_schema: "keyword" });
  }
}

export async function recreateCollection(name: string) {
  await qdrant("DELETE", `/collections/${name}`).catch(() => {});
  await qdrant("PUT", `/collections/${name}`, {
    vectors: { dense: { size: 384, distance: "Cosine" } },
    sparse_vectors: { bm25: { modifier: "idf" } },
  });
  await ensureIndexes(name);
}

/** Every point MUST carry its subject id in payload `course` (strict per-subject isolation). */
export async function upsertTexts(name: string, courseId: string, points: { id: number; text: string; payload: Record<string, unknown> }[]) {
  if (!courseId) throw new Error("upsertTexts: courseId is required");
  for (let i = 0; i < points.length; i += 32) {
    await qdrant("PUT", `/collections/${name}/points?wait=true`, {
      points: points.slice(i, i + 32).map((p) => ({
        id: p.id,
        payload: { ...p.payload, course: courseId },
        vector: { dense: { text: p.text, model: DENSE_MODEL }, bm25: { text: p.text, model: SPARSE_MODEL } },
      })),
    });
  }
}

export interface Hit<P> {
  id: number;
  score: number;
  payload: P;
}

/**
 * The search filter for one subject: only points whose `course` is this subject, and paper BODY chunks only
 * for papers the student marked "discussed in detail". Pure, so eval/isolation-check.mts can test it offline.
 */
export function courseFilter(courseId: string, detailedPapers: string[] = []) {
  if (!courseId) throw new Error("courseFilter: courseId is required");
  return {
    must: [{ key: "course", match: { value: courseId } }],
    must_not: [
      {
        must: [{ key: "kind", match: { value: "paper" } }],
        ...(detailedPapers.length ? { must_not: [{ key: "paper", match: { any: detailedPapers } }] } : {}),
      },
    ],
  };
}

/** Defence in depth: drop anything whose payload isn't this subject's (never trust the filter alone). */
export function onlyCourse<T extends { payload: { course?: unknown } }>(courseId: string, hits: T[]): T[] {
  return hits.filter((h) => h.payload.course === courseId);
}

export const NOT_TAGGED = "This subject's index has no course tags yet: run `npx tsx --env-file=.env.local scripts/tag-course.mts` or re-ingest.";

/**
 * Hybrid search over ONE subject's material. Always filtered by `course` (never retried unfiltered).
 * Paper BODY chunks (kind "paper") are only searched for papers in `detailedPapers`; abstracts always are.
 * Each hit's fused score is multiplied by its payload `weight` (paper abstract 0.3, body 0.5, course
 * material 1), so papers only win when nothing in the course material is close.
 */
export async function hybridSearch<P extends { weight?: number; course?: string }>(name: string, courseId: string, query: string, limit = 5, detailedPapers: string[] = []): Promise<Hit<P>[]> {
  const filter = courseFilter(courseId, detailedPapers);
  const res = await qdrant<{ points: Hit<P>[] }>("POST", `/collections/${name}/points/query`, {
    prefetch: [
      { query: { text: query, model: DENSE_MODEL }, using: "dense", limit: 20, filter },
      { query: { text: query, model: SPARSE_MODEL }, using: "bm25", limit: 20, filter },
    ],
    query: { fusion: "rrf" },
    filter,
    limit: limit + 5,
    with_payload: true,
  }).catch((err: unknown) => {
    if (err instanceof Error && /Index required/i.test(err.message)) throw new Error(`Qdrant: ${NOT_TAGGED}`);
    throw err;
  });
  return onlyCourse(courseId, res.points)
    .map((h) => ({ ...h, score: h.score * (h.payload.weight ?? 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Every point's payload (or the listed fields) for ONE subject, paging through the collection.
 * `courseId: null` = unfiltered, only for maintenance scripts that tag or inspect a collection.
 */
export async function scrollAll<P>(name: string, courseId: string | null, fields?: string[]): Promise<{ id: number; payload: P }[]> {
  const out: { id: number; payload: P }[] = [];
  let offset: unknown = null;
  const withPayload = fields && courseId ? [...new Set([...fields, "course"])] : (fields ?? true);
  do {
    const res: { points: { id: number; payload: P }[]; next_page_offset: unknown } = await qdrant("POST", `/collections/${name}/points/scroll`, {
      limit: 256,
      with_payload: withPayload,
      with_vector: false,
      ...(courseId ? { filter: { must: [{ key: "course", match: { value: courseId } }] } } : {}),
      ...(offset !== null ? { offset } : {}),
    });
    out.push(...(courseId ? res.points.filter((p) => (p.payload as { course?: unknown }).course === courseId) : res.points));
    offset = res.next_page_offset ?? null;
  } while (offset !== null);
  return out;
}

/** Overwrite some payload keys on the given points (no re-embedding). */
export async function setPayload(name: string, ids: number[], payload: Record<string, unknown>) {
  if (!ids.length) return;
  await qdrant("POST", `/collections/${name}/points/payload?wait=true`, { payload, points: ids });
}
