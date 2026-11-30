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

export async function hybridSearch<P>(name: string, query: string, limit = 5): Promise<Hit<P>[]> {
  const res = await qdrant<{ points: Hit<P>[] }>("POST", `/collections/${name}/points/query`, {
    prefetch: [
      { query: { text: query, model: DENSE_MODEL }, using: "dense", limit: 20 },
      { query: { text: query, model: SPARSE_MODEL }, using: "bm25", limit: 20 },
    ],
    query: { fusion: "rrf" },
    limit,
    with_payload: true,
  });
  return res.points;
}
