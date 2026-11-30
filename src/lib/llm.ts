// Server-side Groq wrapper for structured JSON extraction.
//
// - Uses Structured Outputs (response_format json_schema, strict) so the model
//   can only return JSON matching our zod schema; we then validate with zod too.
// - Primary model GROQ_MODEL (default openai/gpt-oss-120b); on a rate-limit
//   error (HTTP 429) retries once on GROQ_FALLBACK_MODEL (default openai/gpt-oss-20b).
// - Only public course documents (handouts, past papers, syllabi) are sent here;
//   never the student's progress or grades.

import Groq, { RateLimitError } from "groq-sdk";
import { z } from "zod";

const PRIMARY = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const FALLBACK = process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b";

let client: Groq | null = null;
function groq(): Groq {
  if (!process.env.GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is not set. Copy .env.example to .env.local and add your key.");
  }
  client ??= new Groq({ apiKey: process.env.GROQ_API_KEY });
  return client;
}

type JsonSchema = Record<string, unknown>;

/**
 * Strict mode needs every object to list all its properties as required and
 * forbid extras. Optional fields should be modelled as `.nullable()` in zod.
 */
function strictify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictify);
  if (!node || typeof node !== "object") return node;
  const out: JsonSchema = {};
  for (const [k, v] of Object.entries(node as JsonSchema)) {
    if (k === "$schema") continue;
    out[k] = strictify(v);
  }
  if (out.type === "object" && out.properties && typeof out.properties === "object") {
    out.required = Object.keys(out.properties as JsonSchema);
    out.additionalProperties = false;
  }
  return out;
}

export interface ExtractResult<T> {
  data: T;
  model: string;
  usedFallback: boolean;
}

export async function extractJson<T>(opts: {
  schema: z.ZodType<T>;
  schemaName: string;
  system: string;
  user: string;
}): Promise<ExtractResult<T>> {
  const jsonSchema = strictify(z.toJSONSchema(opts.schema)) as JsonSchema;

  const call = async (model: string) => {
    const res = await groq().chat.completions.create({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: opts.schemaName, schema: jsonSchema, strict: true },
      },
    });
    const text = res.choices[0]?.message?.content ?? "";
    return opts.schema.parse(JSON.parse(text));
  };

  try {
    return { data: await call(PRIMARY), model: PRIMARY, usedFallback: false };
  } catch (err) {
    if (err instanceof RateLimitError && FALLBACK && FALLBACK !== PRIMARY) {
      return { data: await call(FALLBACK), model: FALLBACK, usedFallback: true };
    }
    throw err;
  }
}
