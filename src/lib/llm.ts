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
/**
 * Model for one-time build jobs (ingest topics, predict, demo cache), separate from the live product model:
 * GROQ_BUILD_MODEL, else GROQ_MODEL, else gpt-oss-120b. E.g. GROQ_BUILD_MODEL=qwen/qwen3.8-27b to spare the 120b quota.
 */
export const BUILD_MODEL = () => process.env.GROQ_BUILD_MODEL || PRIMARY();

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

export type LlmSource = "primary" | "retry" | "fallback" | "cache" | "demo";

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

/** Seconds Groq asks us to wait: retry-after header, else "try again in 9m31.5s" in the message. */
function retryAfterSecs(err: APIError): number | null {
  const h = err.headers as Headers | undefined;
  const hdr = Number(h?.get?.("retry-after"));
  if (Number.isFinite(hdr) && hdr > 0) return hdr;
  if (/try again in [\d.]+ms/i.test(err.message)) return 1;
  const m = /try again in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(err.message);
  if (!m || !m[1]) return null;
  const num = (re: RegExp) => Number(re.exec(m[1]!)?.[1] ?? 0);
  return num(/([\d.]+)h/) * 3600 + num(/([\d.]+)m/) * 60 + num(/([\d.]+)s/) || null;
}

/** Daily quota (tokens/requests per day) rather than the per-minute limit: waiting won't help tonight. */
function isDailyLimit(err: APIError): boolean {
  if (err.status !== 429) return false;
  return /per day|\(TPD\)|\(RPD\)/i.test(err.message) || (retryAfterSecs(err) ?? 0) > DAILY_AFTER_SECS;
}

const DAILY_AFTER_SECS = 90;
/** Longest per-minute wait we sit through (route maxDuration is 60s). */
const MINUTE_WAIT_CAP_SECS = 45;
const MINUTE_RETRIES = 2;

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
  /** A saved answer (demo cache) to serve if the daily quota is reached, before the backup model. */
  demoData?: T | null;
}): Promise<ExtractResult<T>> {
  const jsonSchema = strictify(z.toJSONSchema(opts.schema)) as JsonSchema;
  const status = opts.onStatus ?? (() => {});
  const key = createHash("sha256").update(`${opts.schemaName}\n${opts.system}\n${opts.user}`).digest("hex");
  const primary = opts.model ?? PRIMARY();
  const fallback = primary === FALLBACK() ? PRIMARY() : FALLBACK();
  const strict = process.env.LLM_NO_FALLBACK === "1";

  const call = async (model: string) => {
    // gpt-oss: strict structured outputs + reasoning effort. Other models (e.g. qwen as a build model):
    // JSON mode with the schema in the prompt, any <think> block stripped, then the same zod validation.
    const gptOss = /gpt-oss/.test(model);
    const res = await groq().chat.completions.create({
      model,
      temperature: opts.temperature ?? 0,
      ...(opts.reasoningEffort && gptOss ? { reasoning_effort: opts.reasoningEffort } : {}),
      messages: [
        { role: "system", content: gptOss ? opts.system : `${opts.system}\n\nReply with ONE JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}` },
        { role: "user", content: opts.user },
      ],
      response_format: gptOss ? { type: "json_schema", json_schema: { name: opts.schemaName, schema: jsonSchema, strict: true } } : { type: "json_object" },
    });
    const raw = res.choices[0]?.message?.content ?? "";
    const text = gptOss ? raw : raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    const data = opts.schema.parse(JSON.parse(text));
    remember(key, data);
    return data;
  };

  const savedOr = (why: string): ExtractResult<T> | null => {
    if (opts.demoData) {
      status(`${why} Showing the saved demo answer.`);
      return { data: opts.demoData, model: "demo cache", usedFallback: true, source: "demo" };
    }
    if (CACHE.has(key)) {
      status(`${why} Showing the last saved result for this request.`);
      return { data: CACHE.get(key) as T, model: "cache", usedFallback: true, source: "cache" };
    }
    return null;
  };

  // 1 + 2: primary; on the per-minute limit, count down out loud and retry the SAME model.
  for (let attempt = 0; ; attempt++) {
    try {
      return { data: await call(primary), model: primary, usedFallback: attempt > 0, source: attempt ? "retry" : "primary" };
    } catch (err) {
      if (!isBusy(err) || strict) throw err;
      if (isDailyLimit(err)) break;
      if (attempt >= MINUTE_RETRIES) {
        const saved = savedOr("Still high demand.");
        if (saved) return saved;
        throw new RouteError("High demand on the AI service right now. Please try again in a minute.", 503);
      }
      const secs = Math.min(MINUTE_WAIT_CAP_SECS, Math.max(2, Math.ceil(retryAfterSecs(err) ?? 5)));
      for (let left = secs; left > 0; left--) {
        status(`High demand — retrying in ${left}s…`);
        await sleep(1000);
      }
    }
  }

  // 3: daily quota reached. Saved demo answer first, then the backup model, clearly labelled.
  const saved = savedOr("Today's AI quota is used up.");
  if (saved) return saved;
  if (fallback && fallback !== primary) {
    try {
      status(`Today's AI quota is used up. Answering with the backup model (${short(fallback)})…`);
      return { data: await call(fallback), model: fallback, usedFallback: true, source: "fallback" };
    } catch (err) {
      console.warn(`LLM fallback ${fallback} failed:`, err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }
  throw new RouteError("Today's AI quota is used up and the backup model is unavailable. Please try again later.", 503);
}

// ---------- vision (ingest-time image captions) ----------

export const VISION_MODEL = () => process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b";

/** Plain-text description of an image (data: URL). Strips any <think> block the model emits. */
export async function describeImage(dataUrl: string, prompt: string): Promise<string> {
  const res = await groq().chat.completions.create({
    model: VISION_MODEL(),
    temperature: 0.2,
    max_completion_tokens: 900,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
  });
  const text = res.choices[0]?.message?.content ?? "";
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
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
