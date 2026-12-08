// The textbook pages Ahead indexes: the ONE place to change them. Then run `npm run ingest -- --textbook`.
//
// Each section becomes its own resource, so a chapter only searches its own pages of the book.
// Pages are PDF pages, both ends included (for this book: printed page + 24). Keep sections from overlapping,
// or the shared pages are indexed twice. Tags are set the first time a section is indexed; after that the
// tags in the Resources panel win.

import type { ChapterId } from "../course";
import type { PageRange } from "./courses";

export interface TextbookSection {
  key: string;
  title: string;
  pages: PageRange[];
  chapters: ChapterId[];
}

/** File in data/textbook/. MCP and Knowledge Graphs have no section: the book never mentions either. */
export const TEXTBOOK: { file: string; sections: TextbookSection[] } = {
  file: "AIEngineeringBuildingApplicationsWithFoundationModels.pdf",
  sections: [
    // Ch. 6 up to term-based retrieval; then combining retrievers, retrieval optimization, RAG beyond texts.
    { key: "B-ai-engineering-rag", title: "AI Engineering: RAG", pages: [[277, 283], [291, 298]], chapters: ["rag"] },
    // Ch. 3 "Introduction to Embedding"; ch. 6 embedding-based retrieval, vector databases, ANN algorithms.
    { key: "B-ai-engineering-vector-search", title: "AI Engineering: Embeddings and Vector Search", pages: [[158, 160], [284, 290]], chapters: ["vector-databases", "rag"] },
    // Ch. 6 "Agents", "Memory" and summary; ch. 10 "Add Agent Patterns".
    { key: "B-ai-engineering-agents", title: "AI Engineering: Agents and Memory", pages: [[299, 330], [487, 488]], chapters: ["agents"] },
    // Ch. 2 p. 92 (parameters × bytes = GPU memory) and "Post-Training" (supervised and preference finetuning); all of ch. 7 (memory math, number formats, quantization).
    // Ch. 9, only the pages for numericals: 441 parameters × bytes × tokens/s, 446 precision vs FLOP/s,
    // 451 compression and quantization, 458-459 KV cache size.
    { key: "B-ai-engineering-finetuning", title: "AI Engineering: Finetuning", pages: [[92, 92], [102, 111], [331, 386], [441, 441], [446, 446], [451, 451], [458, 459]], chapters: ["fine-tuning"] },
    // Ch. 5 "Defensive Prompt Engineering"; ch. 10 "Put in Guardrails".
    { key: "B-ai-engineering-guardrails", title: "AI Engineering: Prompt Attacks and Guardrails", pages: [[259, 275], [475, 479]], chapters: ["guardrails"] },
  ],
};

/** "277-283, 291" -> [[277,283],[291,291]], sorted and merged. Empty = undefined (whole book). Throws on anything else. */
export function parsePages(text: string): PageRange[] | undefined {
  if (!text.trim()) return undefined;
  const ranges = text.split(",").map((part): PageRange => {
    const m = /^\s*(\d{1,5})\s*(?:[-–]\s*(\d{1,5})\s*)?$/.exec(part);
    const from = Number(m?.[1]);
    const to = Number(m?.[2] ?? m?.[1]);
    if (!m || from < 1 || to < from) throw new Error(`"${part.trim()}" isn't a page range. Write it like 277-299, 340.`);
    return [from, to];
  });
  const out: PageRange[] = [];
  for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
