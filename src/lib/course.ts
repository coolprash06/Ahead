// The one course Ahead teaches. Its topics come from the ingested material (rag/courses.ts).
export const COURSE = { code: "BITS F471", title: "Introduction to Large Language Models" };

/** The exam syllabus, in order. Which resources belong to a chapter: the manifest (rag/manifest.ts). */
export const CHAPTERS = [
  { id: "rag", title: "RAG", covers: "retrieval-augmented generation: chunking, retrieval, reranking, query rewriting, RAG evaluation" },
  { id: "mcp", title: "MCP", covers: "the Model Context Protocol: hosts, clients, servers, tools, resources and prompts" },
  { id: "fine-tuning", title: "Fine-Tuning", covers: "supervised and preference fine-tuning, LoRA / PEFT, quantization, when to fine-tune" },
  { id: "agents", title: "AI Agents", covers: "agents, tool use, planning, reflection, memory, multi-agent systems" },
  { id: "knowledge-graphs", title: "Knowledge Graphs", covers: "entities and relations, graph databases, GraphRAG" },
  { id: "vector-databases", title: "Vector Databases", covers: "embeddings, similarity search, approximate nearest neighbours, HNSW, IVF, product quantization" },
  { id: "guardrails", title: "Guardrails", covers: "input and output guardrails, prompt injection, jailbreaks, safety and data leaks" },
] as const;

export type ChapterId = (typeof CHAPTERS)[number]["id"];
export const CHAPTER_IDS = CHAPTERS.map((c) => c.id) as [ChapterId, ...ChapterId[]];
export const chapterTitle = (id: ChapterId) => CHAPTERS.find((c) => c.id === id)!.title;
