// One-sentence description of the student for the Your Twin profile card (gpt-oss-20b, small job).

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";

const Summary = z.object({ summary: z.string().describe("one sentence, max 25 words") });

export async function summarizeTwin(profile: string, onStatus?: StatusFn) {
  const system =
    'Write ONE sentence (max 25 words) describing how this student learns, for their own profile card, in the style: "Learns best through analogies, prefers short answers, strong in retrieval, struggling with RAG evaluation." Use up to 4 comma-separated traits: how they learn best, answer length or comfort with maths, ONE strength (the single most notable strong topic), ONE struggle (the single most pressing weak topic). Leave out any trait the profile doesn\'t state. Shorten topic names to 1-3 words. No name, no "you", only facts from the profile.';
  const res = await extractJson({ schema: Summary, schemaName: "summary", system, user: profile, onStatus, model: process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b", reasoningEffort: "low", temperature: 0.3 });
  return { summary: res.data.summary.trim(), model: res.model };
}
