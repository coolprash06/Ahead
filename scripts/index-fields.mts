// Add any missing payload indexes to the live Qdrant collection. Run once after INDEXED_FIELDS (qdrant.ts)
// changes: no re-embedding, no AI calls, points are untouched. Safe to re-run.
//
//   npm run index-fields

import { MATERIAL } from "../src/lib/rag/courses";
import { ensureIndexes } from "../src/lib/rag/qdrant";

const fields = await ensureIndexes(MATERIAL.collection);
console.log(`${MATERIAL.collection}: keyword indexes ready on ${fields.join(", ")}`);
