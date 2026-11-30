// Server-side Groq wrapper for structured JSON extraction.
//
// - Uses Structured Outputs (response_format json_schema, strict) so the model
//   can only return JSON matching our zod schema; we then validate with zod too.
// - Busy handling (Groq free tier is ~8k tokens/min), all explicit so nothing
//   waits silently: the SDK's own retries are OFF (maxRetries 0).
//     1. GROQ_MODEL (default openai/gpt-oss-120b)
//     2. on 429/503: short wait (Groq's retry-after, capped at RETRY_WAIT_CAP_MS), same model once more
//     3. still busy: GROQ_FALLBACK_MODEL (default openai/gpt-oss-20b)
//     4. still failing: the last good result for the exact same request, if this server has one
//   Each step is reported through `onStatus` so the UI can say what's happening.
// - Set LLM_NO_FALLBACK=1 (the eval scripts do) to measure the primary model only.

import { createHash } from "node:crypto";
import Groq, { APIError } from "groq-sdk";
import { z } from "zod";

const PRIMARY = () => process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const FALLBACK = () => process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b";
const RETRY_WAIT_CAP_MS = 6000;
const RETRY_WAIT_MIN_MS = 1500;

let client: Groq | null = null;
function groq(): Groq {
  if (!process.env.GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is not set. Copy .env.example to .env.local and add your key.");
  }
  client ??= new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0, timeout: 45_000 });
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

export type LlmSource = "primary" | "retry" | "fallback" | "cache";

export interface ExtractResult<T> {
  data: T;
  model: string;
  /** True when the answer did not come from the primary model on a fresh call. */
  usedFallback: boolean;
  source: LlmSource;
}

export type StatusFn = (message: string) => void;

/** Groq is busy (rate limit or over capacity): worth retrying or falling back. */
function isBusy(err: unknown): err is APIError {
  return err instanceof APIError && (err.status === 429 || err.status === 503 || err.status === 498);
}

/** Groq sends retry-after in seconds; clamp it to a short demo-friendly wait. */
function retryWaitMs(err: APIError): number {
  const h = err.headers as Headers | undefined;
  const secs = Number(h?.get?.("retry-after"));
  const ms = Number.isFinite(secs) && secs > 0 ? secs * 1000 : 3000;
  return Math.min(RETRY_WAIT_CAP_MS, Math.max(RETRY_WAIT_MIN_MS, ms));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (m: string) => m.replace(/^openai\//, "");

// Last good result per exact request (in-memory: survives within one server
// process, which covers repeated demo uploads; serverless cold starts lose it).
const CACHE = new Map<string, unknown>();
const CACHE_MAX = 64;
function remember(key: string, value: unknown) {
  CACHE.delete(key);
  CACHE.set(key, value);
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value as string);
}

export async function extractJson<T>(opts: {
  schema: z.ZodType<T>;
  schemaName: string;
  system: string;
  user: string;
  onStatus?: StatusFn;
  /** Override the primary model (e.g. gpt-oss-20b for small jobs); the other model becomes the fallback. */
  model?: string;
  temperature?: number;
  /** gpt-oss reasoning effort; "low" saves tokens (and free-tier TPM) on simple jobs. */
  reasoningEffort?: "low" | "medium" | "high";
}): Promise<ExtractResult<T>> {
  const jsonSchema = strictify(z.toJSONSchema(opts.schema)) as JsonSchema;
  const status = opts.onStatus ?? (() => {});
  const key = createHash("sha256").update(`${opts.schemaName}\n${opts.system}\n${opts.user}`).digest("hex");
  const primary = opts.model ?? PRIMARY();
  const fallback = primary === FALLBACK() ? PRIMARY() : FALLBACK();
  const strict = process.env.LLM_NO_FALLBACK === "1";

  const call = async (model: string) => {
    const res = await groq().chat.completions.create({
      model,
      temperature: opts.temperature ?? 0,
      ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort } : {}),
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
    const data = opts.schema.parse(JSON.parse(text));
    remember(key, data);
    return data;
  };

  let lastErr: unknown;

  // 1 + 2: primary, then one short-wait retry on the same model.
  try {
    return { data: await call(primary), model: primary, usedFallback: false, source: "primary" };
  } catch (err) {
    lastErr = err;
    if (!isBusy(err) || strict) throw err;
    const wait = retryWaitMs(err);
    status(`The AI service is busy. Retrying in ${Math.round(wait / 1000)}s…`);
    await sleep(wait);
  }
  try {
    status(`Retrying with ${short(primary)}…`);
    return { data: await call(primary), model: primary, usedFallback: true, source: "retry" };
  } catch (err) {
    lastErr = err;
    if (!isBusy(err)) throw err;
  }

  // 3: smaller model (separate rate-limit bucket on Groq).
  if (fallback && fallback !== primary) {
    try {
      status(`Still busy. Switching to the backup model (${short(fallback)})…`);
      return { data: await call(fallback), model: fallback, usedFallback: true, source: "fallback" };
    } catch (err) {
      lastErr = err;
      console.warn(`LLM fallback ${fallback} failed:`, err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }

  // 4: last good answer for this exact request.
  if (CACHE.has(key)) {
    status("AI unavailable right now. Using the last saved result for this request.");
    return { data: CACHE.get(key) as T, model: "cache", usedFallback: true, source: "cache" };
  }
  throw lastErr;
}

// ---------- status streaming for API routes ----------
// Route handlers that call the LLM return NDJSON: zero or more
// {"type":"status","message":...} lines, then one {"type":"result",...} or
// {"type":"error","error":...,"status":n} line. Client side: readStatusStream().

export class RouteError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export function statusStream(work: (status: StatusFn) => Promise<Record<string, unknown>>): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
      try {
        const result = await work((message) => send({ type: "status", message }));
        send({ type: "result", ...result });
      } catch (err) {
        const status = err instanceof RouteError ? err.status : 502;
        const message = err instanceof RouteError ? err.message : "The AI call failed.";
        if (!(err instanceof RouteError)) console.error("LLM route failed:", err instanceof Error ? err.message : err);
        send({ type: "error", error: message, status });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
