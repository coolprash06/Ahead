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

export async function recreateCollection(name: string) {
  await qdrant("DELETE", `/collections/${name}`).catch(() => {});
  await qdrant("PUT", `/collections/${name}`, {
    vectors: { dense: { size: 384, distance: "Cosine" } },
    sparse_vectors: { bm25: { modifier: "idf" } },
  });
  // Keyword indexes for the paper filter (Qdrant Cloud may refuse unindexed filters).
  for (const field of ["kind", "paper"]) {
    await qdrant("PUT", `/collections/${name}/index?wait=true`, { field_name: field, field_schema: "keyword" });
  }
}

export async function upsertTexts(name: string, points: { id: number; text: string; payload: Record<string, unknown> }[]) {
  for (let i = 0; i < points.length; i += 32) {
    await qdrant("PUT", `/collections/${name}/points?wait=true`, {
      points: points.slice(i, i + 32).map((p) => ({
        id: p.id,
        payload: p.payload,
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
 * Hybrid search over course material. Paper BODY chunks (kind "paper") are only
 * searched for papers in `detailedPapers` (the student marked them "discussed in
 * detail in class"); abstracts always are. Each hit's fused score is multiplied
 * by its payload `weight` (paper abstract 0.3, body 0.5, course material 1), so
 * papers only win when nothing in the course material is close.
 */
export async function hybridSearch<P extends { weight?: number }>(name: string, query: string, limit = 5, detailedPapers: string[] = []): Promise<Hit<P>[]> {
  const hideBodies = {
    must_not: [
      {
        must: [{ key: "kind", match: { value: "paper" } }],
        ...(detailedPapers.length ? { must_not: [{ key: "paper", match: { any: detailedPapers } }] } : {}),
      },
    ],
  };
  const run = (filter?: unknown) =>
    qdrant<{ points: Hit<P>[] }>("POST", `/collections/${name}/points/query`, {
      prefetch: [
        { query: { text: query, model: DENSE_MODEL }, using: "dense", limit: 20, ...(filter ? { filter } : {}) },
        { query: { text: query, model: SPARSE_MODEL }, using: "bm25", limit: 20, ...(filter ? { filter } : {}) },
      ],
      query: { fusion: "rrf" },
      limit: limit + 5,
      with_payload: true,
    });
  // A collection indexed before papers existed has no "kind" index (and no paper chunks): search it unfiltered.
  const res = await run(hideBodies).catch((err: unknown) => {
    if (err instanceof Error && /Index required/i.test(err.message)) return run();
    throw err;
  });
  return res.points
    .map((h) => ({ ...h, score: h.score * (h.payload.weight ?? 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Every point's payload (or the listed payload fields), paging through the collection. */
export async function scrollAll<P>(name: string, fields?: string[]): Promise<{ id: number; payload: P }[]> {
  const out: { id: number; payload: P }[] = [];
  let offset: unknown = null;
  do {
    const res: { points: { id: number; payload: P }[]; next_page_offset: unknown } = await qdrant("POST", `/collections/${name}/points/scroll`, {
      limit: 256,
      with_payload: fields ?? true,
      with_vector: false,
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
