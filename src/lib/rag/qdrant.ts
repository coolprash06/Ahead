// Qdrant Cloud over plain REST (server / scripts only: needs QDRANT_API_KEY).
// Embeddings are computed by Qdrant Cloud Inference, so there is no local
// model: points and queries are sent as text with a model name.
//   dense:  sentence-transformers/all-minilm-l6-v2 (384-d, cosine)
//   sparse: qdrant/bm25 (IDF modifier)
// Search = both, fused with reciprocal rank fusion (hybrid).

import type { ChunkKind } from "./material";
import { rankHits, RANKING } from "./ranking";

const DENSE_MODEL = "sentence-transformers/all-minilm-l6-v2";
const SPARSE_MODEL = "qdrant/bm25";

function env() {
  const url = process.env.QDRANT_URL?.replace(/\/$/, "");
  const key = process.env.QDRANT_API_KEY;
  if (!url || !key) throw new Error("QDRANT_URL / QDRANT_API_KEY are not set. Add them to .env.local.");
  return { url, key };
}

async function qdrant<T = unknown>(method: string, p: string, body?: unknown): Promise<T> {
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
const INDEXED_FIELDS = ["kind", "paper", "source"] as const;

export async function recreateCollection(name: string) {
  await qdrant("DELETE", `/collections/${name}`).catch(() => {});
  await qdrant("PUT", `/collections/${name}`, {
    vectors: { dense: { size: 384, distance: "Cosine" } },
    sparse_vectors: { bm25: { modifier: "idf" } },
  });
  await ensureIndexes(name);
}

/** Create the payload indexes (no effect on ones that exist, and no re-embedding). Returns the field names. */
export async function ensureIndexes(name: string): Promise<readonly string[]> {
  for (const field of INDEXED_FIELDS) {
    await qdrant("PUT", `/collections/${name}/index?wait=true`, { field_name: field, field_schema: "keyword" });
  }
  return INDEXED_FIELDS;
}

/** True for Qdrant's "Index required but not found" error: the collection predates a field in INDEXED_FIELDS. */
export function isMissingIndex(err: unknown): boolean {
  return err instanceof Error && /index required/i.test(err.message);
}

/** Only the chunks of these source files (payload `source`, e.g. "L1", "S-week01-llm-introduction"). */
const sourceFilter = (sources: string[]) => ({ must: [{ key: "source", match: { any: sources } }] });

export async function upsertTexts(name: string, points: { id: number; text: string; payload: Record<string, unknown> }[], onProgress?: (done: number) => void) {
  for (let i = 0; i < points.length; i += 32) {
    onProgress?.(i);
    await qdrant("PUT", `/collections/${name}/points?wait=true`, {
      points: points.slice(i, i + 32).map((p) => ({
        id: p.id,
        payload: p.payload,
        vector: { dense: { text: p.text, model: DENSE_MODEL }, bm25: { text: p.text, model: SPARSE_MODEL } },
      })),
    });
  }
}

export async function deletePoints(name: string, ids: number[]) {
  if (ids.length) await qdrant("POST", `/collections/${name}/points/delete?wait=true`, { points: ids });
}

interface Hit<P> {
  id: number;
  score: number;
  payload: P;
}

/** Hides paper BODY chunks, except for the papers (slugs) in `fullPapers`. */
function paperFilter(fullPapers: string[]) {
  return {
    must_not: [
      {
        must: [{ key: "kind", match: { value: "paper" } }],
        ...(fullPapers.length ? { must_not: [{ key: "paper", match: { any: fullPapers } }] } : {}),
      },
    ],
  };
}

/** What to search: everything, one file, or a chapter's files. */
export type SearchScope = { file: string } | { sources: string[] } | null;

/**
 * Hybrid search over the course material, ranked by source type (ranking.ts).
 * Paper BODY chunks (kind "paper") are only searched for papers in `fullPapers` (course papers + "discussed in detail"); abstracts always are.
 * A paper the student scoped to (`file`) is searched in full, whatever `fullPapers` says.
 */
export async function hybridSearch<P extends { kind: ChunkKind; source: string }>(name: string, query: string, opts: { limit: number; fullPapers: string[]; coursePapers: string[]; scope: SearchScope }): Promise<P[]> {
  const { scope } = opts;
  const oneFile = !!scope && "file" in scope;
  const inScope = scope ? sourceFilter("file" in scope ? [scope.file] : scope.sources) : { must: [] };
  const filter = oneFile ? inScope : { ...inScope, ...paperFilter(opts.fullPapers) };
  const search = (body: Record<string, unknown>) => qdrant<{ points: Hit<P>[] }>("POST", `/collections/${name}/points/query`, { ...body, with_payload: true });
  const [fused, primary] = await Promise.all([
    search({
      prefetch: [
        { query: { text: query, model: DENSE_MODEL }, using: "dense", limit: 20, filter },
        { query: { text: query, model: SPARSE_MODEL }, using: "bm25", limit: 20, filter },
      ],
      query: { fusion: "rrf" },
      filter,
      limit: 40,
    }),
    // The professor's material on its own, so a long textbook can't push it out of the candidates (one file: nothing to balance).
    oneFile
      ? { points: [] }
      : search({
          query: { text: query, model: DENSE_MODEL },
          using: "dense",
          filter: { must: [...inScope.must, { key: "kind", match: { any: RANKING.primary } }] },
          score_threshold: RANKING.relevantCosine,
          limit: opts.limit,
        }),
  ]);
  return rankHits(fused.points, primary.points, opts.limit, opts.coursePapers);
}

/** Cosine similarity of the closest chunk to the query (0 if there is none): hybridSearch() always returns something, this says whether it can be relevant. */
export async function topSimilarity(name: string, query: string, scope: SearchScope): Promise<number> {
  const filter = scope ? sourceFilter("file" in scope ? [scope.file] : scope.sources) : undefined;
  const { points } = await qdrant<{ points: { score: number }[] }>("POST", `/collections/${name}/points/query`, { query: { text: query, model: DENSE_MODEL }, using: "dense", limit: 1, with_payload: false, ...(filter ? { filter } : {}) });
  return points[0]?.score ?? 0;
}

/** The passages of these sources that are closest in meaning to the query, best first, without any ranking by source type. */
export async function searchSources<P>(name: string, query: string, sources: string[], limit: number, minSimilarity: number): Promise<{ id: number; score: number; payload: P }[]> {
  const { points } = await qdrant<{ points: Hit<P>[] }>("POST", `/collections/${name}/points/query`, { query: { text: query, model: DENSE_MODEL }, using: "dense", limit, score_threshold: minSimilarity, with_payload: true, filter: sourceFilter(sources) });
  return points;
}

/** The listed payload fields of every point (or of one source's points), in id order = reading order, paging through the collection. */
export async function scrollAll<P>(name: string, fields: string[], source: string | null = null): Promise<{ id: number; payload: P }[]> {
  const out: { id: number; payload: P }[] = [];
  let offset: unknown = null;
  do {
    const res: { points: { id: number; payload: P }[]; next_page_offset: unknown } = await qdrant("POST", `/collections/${name}/points/scroll`, {
      limit: 256,
      with_payload: fields,
      with_vector: false,
      ...(source ? { filter: sourceFilter([source]) } : {}),
      ...(offset !== null ? { offset } : {}),
    });
    out.push(...res.points);
    offset = res.next_page_offset ?? null;
  } while (offset !== null);
  return out;
}

/** Overwrite some payload keys on the given points (no re-embedding). */
export async function setPayload(name: string, ids: number[], payload: Record<string, unknown>) {
  if (!ids.length) return;
  await qdrant("POST", `/collections/${name}/points/payload?wait=true`, { payload, points: ids });
}
