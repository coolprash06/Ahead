// Server-side LLM wrapper for structured JSON extraction. Two providers, chosen by model id:
// "gemini-…" -> Google Gemini (REST, GEMINI_API_KEY), anything else -> Groq (GROQ_API_KEY).
//
// - Groq gpt-oss: Structured Outputs (json_schema, strict). Gemini: responseJsonSchema (JSON mode). Other Groq
//   models: JSON mode + the schema in the prompt. Every answer is then validated with the same zod schema.
// - Routing (user decisions): live doubt chat + handout + onboarding = Groq gpt-oss-120b (GROQ_MODEL); Curator +
//   Your Twin summary = Groq gpt-oss-20b; build jobs (ingest topics, predict, demo cache plan B) + the in-app past-paper
//   upload = Gemini Flash (GEMINI_MODEL, default gemini-3.8-flash).
// - Busy handling, all explicit so nothing waits silently (SDK retries OFF):
//     1. the primary model
//     2. per-minute limit: count down (retry-after, capped) and retry the SAME model, up to 2 times;
//        then the saved demo answer / last good result, else a clear 503
//     3. daily quota: saved demo answer -> the cross-provider fallback chain -> last good result.
//        Chain: Groq primary -> Gemini Flash, then Groq gpt-oss-20b (never 120b as a fallback: its quota is for
//        the live chat); Gemini primary -> Groq gpt-oss-20b. The result carries the model + source "fallback",
//        and the UI labels it.
//   Each step is reported through `onStatus` so the UI can say what's happening.
// - Set LLM_NO_FALLBACK=1 (the build scripts + evals do) to use the primary model only: a build run stops on the
//   daily quota and resumes from its cache later, so committed outputs are never a silent model mix.

import { createHash } from "node:crypto";
import Groq, { APIError } from "groq-sdk";
import { z } from "zod";

const PRIMARY = () => process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const FALLBACK = () => process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b";
/** Gemini Flash model for build jobs, the past-paper upload and the cross-provider fallback. */
export const GEMINI_MODEL = () => process.env.GEMINI_MODEL || "gemini-3.8-flash";
export const isGemini = (model: string) => /^(models\/)?gemini/i.test(model);
/**
 * Model for one-time build jobs (ingest topics, predict, demo cache): BUILD_MODEL (or the older GROQ_BUILD_MODEL),
 * else Gemini Flash. Plan A for the demo cache: BUILD_MODEL=openai/gpt-oss-120b.
 */
export const BUILD_MODEL = () => process.env.BUILD_MODEL || process.env.GROQ_BUILD_MODEL || GEMINI_MODEL();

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
  /** Tokens billed for this call (prompt + output incl. reasoning), when the provider reports it. */
  tokens?: number;
}

export type StatusFn = (message: string) => void;

/** Gemini HTTP error, shaped like what the busy/daily checks need. */
export class GeminiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter: number | null,
  ) {
    super(message);
  }
}

type ProviderError = APIError | GeminiError;
const isProviderError = (err: unknown): err is ProviderError => err instanceof APIError || err instanceof GeminiError;

/** The provider is busy (rate limit or over capacity): worth retrying or falling back. */
function isBusy(err: unknown): err is ProviderError {
  return isProviderError(err) && (err.status === 429 || err.status === 503 || err.status === 498 || (err instanceof GeminiError && err.status === 500));
}

/** Seconds the provider asks us to wait: Groq retry-after header / "try again in 9m31.5s"; Gemini RetryInfo. */
function retryAfterSecs(err: ProviderError): number | null {
  if (err instanceof GeminiError) return err.retryAfter;
  const h = err.headers as Headers | undefined;
  const hdr = Number(h?.get?.("retry-after"));
  if (Number.isFinite(hdr) && hdr > 0) return hdr;
  if (/try again in [\d.]+ms/i.test(err.message)) return 1;
  const m = /try again in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(err.message);
  if (!m || !m[1]) return null;
  const num = (re: RegExp) => Number(re.exec(m[1]!)?.[1] ?? 0);
  return num(/([\d.]+)h/) * 3600 + num(/([\d.]+)m/) * 60 + num(/([\d.]+)s/) || null;
}

/** A daily-quota error message (Groq TPD/RPD, Gemini "…PerDay…" quota id). Also used by the build scripts to stop at once. */
export const isDailyQuotaMessage = (msg: string) => /per ?day|\(TPD\)|\(RPD\)|limit: 0\b/i.test(msg);

/** Daily quota (tokens/requests per day) rather than the per-minute limit: waiting won't help tonight. */
function isDailyLimit(err: ProviderError): boolean {
  if (err.status !== 429) return false;
  return isDailyQuotaMessage(err.message) || (retryAfterSecs(err) ?? 0) > DAILY_AFTER_SECS;
}

// ---------- Gemini (REST, no SDK) ----------

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/** JSON schema for Gemini's responseJsonSchema: the plain zod schema (no strict-mode additions, no $schema). */
function geminiSchema(schema: z.ZodType): JsonSchema {
  const s = z.toJSONSchema(schema) as JsonSchema;
  delete s.$schema;
  return s;
}

async function geminiJson(opts: { model: string; system: string; user: string; schema: JsonSchema; temperature?: number; reasoningEffort?: "low" | "medium" | "high"; schemaInPrompt?: boolean }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set. Add it to .env.local.");
  const gen3 = /gemini-[3-9]/i.test(opts.model);
  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    ...(opts.schemaInPrompt ? {} : { responseJsonSchema: opts.schema }),
    // Gemini 3+: Google advises keeping the default temperature (1.0); lower values can loop. Older: as asked.
    ...(!gen3 && opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(gen3 && opts.reasoningEffort ? { thinkingConfig: { thinkingLevel: opts.reasoningEffort } } : {}),
  };
  const system = opts.schemaInPrompt ? `${opts.system}\n\nReply with ONE JSON object only, matching this JSON schema:\n${JSON.stringify(opts.schema)}` : opts.system;
  const res = await fetch(`${GEMINI_URL}/${opts.model.replace(/^models\//, "")}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: opts.user }] }], generationConfig }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; status?: string; details?: { "@type"?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[] };
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
    usageMetadata?: { totalTokenCount?: number };
  };
  if (!res.ok || body.error) {
    const d = body.error?.details ?? [];
    const delay = d.find((x) => x.retryDelay)?.retryDelay;
    const quota = d.flatMap((x) => x.violations ?? []).map((v) => v.quotaId).filter(Boolean).join(", ");
    // The message keeps the quota id (e.g. "...PerDay...FreeTier") so the daily-quota check can see it.
    const msg = `Gemini ${res.status} ${body.error?.status ?? ""}: ${(body.error?.message ?? res.statusText).slice(0, 300)}${quota ? ` [quota: ${quota}]` : ""}`;
    throw new GeminiError(msg, res.status, delay ? Number.parseFloat(delay) || null : null);
  }
  const cand = body.candidates?.[0];
  const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  if (!text) throw new Error(`Gemini returned no text (finishReason ${cand?.finishReason ?? "?"}).`);
  return { text: text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim(), tokens: body.usageMetadata?.totalTokenCount };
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
  /** The model that built demoData (shown in the label). */
  demoModel?: string;
}): Promise<ExtractResult<T>> {
  const jsonSchema = strictify(z.toJSONSchema(opts.schema)) as JsonSchema;
  const status = opts.onStatus ?? (() => {});
  const key = createHash("sha256").update(`${opts.schemaName}\n${opts.system}\n${opts.user}`).digest("hex");
  const primary = opts.model ?? PRIMARY();
  // Cross-provider fallback chain for the daily quota (see the header). 120b is never a fallback.
  const chain = (isGemini(primary) ? [FALLBACK()] : [...(process.env.GEMINI_API_KEY ? [GEMINI_MODEL()] : []), FALLBACK()]).filter((m) => m !== primary);
  const strict = process.env.LLM_NO_FALLBACK === "1";
  let tokens: number | undefined;

  const call = async (model: string): Promise<T> => {
    let text: string;
    if (isGemini(model)) {
      const g = { model, system: opts.system, user: opts.user, temperature: opts.temperature, reasoningEffort: opts.reasoningEffort };
      let r;
      try {
        r = await geminiJson({ ...g, schema: geminiSchema(opts.schema) });
      } catch (err) {
        // A schema feature Gemini's JSON-schema mode rejects (400): same call with the schema in the prompt instead.
        if (!(err instanceof GeminiError && err.status === 400 && /schema/i.test(err.message))) throw err;
        r = await geminiJson({ ...g, schema: geminiSchema(opts.schema), schemaInPrompt: true });
      }
      text = r.text;
      tokens = r.tokens;
    } else {
      // gpt-oss: strict structured outputs + reasoning effort. Other Groq models (e.g. qwen):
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
      text = gptOss ? raw : raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
      tokens = res.usage?.total_tokens;
    }
    const data = opts.schema.parse(JSON.parse(text));
    remember(key, data);
    return data;
  };

  const demo = (why: string): ExtractResult<T> | null => {
    if (!opts.demoData) return null;
    status(`${why} Showing the saved demo answer.`);
    return { data: opts.demoData, model: opts.demoModel ?? "demo cache", usedFallback: true, source: "demo" };
  };
  const lastGood = (why: string): ExtractResult<T> | null => {
    if (!CACHE.has(key)) return null;
    status(`${why} Showing the last saved result for this request.`);
    return { data: CACHE.get(key) as T, model: "cache", usedFallback: true, source: "cache" };
  };
  const savedOr = (why: string) => demo(why) ?? lastGood(why);

  // 1 + 2: primary; on the per-minute limit, count down out loud and retry the SAME model.
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await call(primary);
      return { data, model: primary, usedFallback: attempt > 0, source: attempt ? "retry" : "primary", tokens };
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

  // 3: daily quota reached. Saved demo answer first, then the cross-provider chain, then the last good result.
  const why = `Today's quota for ${short(primary)} is used up.`;
  const d = demo(why);
  if (d) return d;
  for (const fb of chain) {
    try {
      status(`${why} Answering with the backup model (${short(fb)})…`);
      const data = await call(fb);
      return { data, model: fb, usedFallback: true, source: "fallback", tokens };
    } catch (err) {
      console.warn(`LLM fallback ${fb} failed:`, err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }
  const lg = lastGood(why);
  if (lg) return lg;
  throw new RouteError("Today's AI quota is used up and the backup models are unavailable. Please try again later.", 503);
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
