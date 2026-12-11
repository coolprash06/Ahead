// Server-side LLM wrapper for structured JSON extraction. Two providers, chosen by model id:
// "gemini-…" -> Google Gemini (REST, GEMINI_API_KEY), anything else -> Groq (GROQ_API_KEY).
//
// - Groq gpt-oss: Structured Outputs (json_schema, strict). Gemini: responseJsonSchema (JSON mode). Other Groq
//   models: JSON mode + the schema in the prompt. Every answer is then validated with the same zod schema.
// - Routing (user decisions): live doubt chat = Groq gpt-oss-120b (GROQ_MODEL); Curator + Your Twin summary =
//   Groq gpt-oss-20b; build jobs (ingest topics) = Gemini Flash (GEMINI_MODEL, default gemini-3.8-flash).
// - Busy handling, all explicit so nothing waits silently (SDK retries OFF):
//     1. the primary model
//     2. per-minute limit: count down (retry-after, capped) and retry the SAME model, up to 2 times;
//        then the last good result, else a clear 503
//     3. daily quota: the cross-provider fallback chain -> last good result.
//        Chain: Groq primary -> Gemini Flash, then Groq gpt-oss-20b (never 120b as a fallback: its quota is for
//        the live chat, except for agent calls that list it in `spares`); Gemini primary -> Groq gpt-oss-20b. The result carries the model + source "fallback",
//        and the UI labels it.
//   Each step is reported through `onStatus` so the UI can say what's happening.
// - Set LLM_NO_FALLBACK=1 (the build scripts do) to use the primary model only: a build run stops on the
//   daily quota and resumes from its cache later, so committed outputs are never a silent model mix.

import { createHash } from "node:crypto";
import Groq, { APIError } from "groq-sdk";
import { z } from "zod";

const PRIMARY = () => process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const FALLBACK = () => process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-20b";
/** Gemini Flash model for build jobs and the cross-provider fallback. */
const GEMINI_MODEL = () => process.env.GEMINI_MODEL || "gemini-3.8-flash";
export const isGemini = (model: string) => /^(models\/)?gemini/i.test(model);
/** Model for one-time build jobs (ingest topics): BUILD_MODEL (or the older GROQ_BUILD_MODEL), else Gemini Flash. */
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

export type LlmSource = "primary" | "retry" | "fallback" | "cache";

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

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: unknown };
}

async function geminiGenerate(model: string, request: Record<string, unknown>) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set. Add it to .env.local.");
  const res = await fetch(`${GEMINI_URL}/${model.replace(/^models\//, "")}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; status?: string; details?: { "@type"?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[] };
    candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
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
  const parts = (cand?.content?.parts ?? []).filter((p) => !p.thought);
  return { parts, text: parts.map((p) => p.text ?? "").join(""), tokens: body.usageMetadata?.totalTokenCount, finishReason: cand?.finishReason };
}

async function geminiJson(opts: { model: string; system: string; user: string; schema: JsonSchema; temperature?: number; reasoningEffort?: "low" | "medium" | "high"; schemaInPrompt?: boolean }) {
  const gen3 = /gemini-[3-9]/i.test(opts.model);
  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    ...(opts.schemaInPrompt ? {} : { responseJsonSchema: opts.schema }),
    // Gemini 3+: Google advises keeping the default temperature (1.0); lower values can loop. Older: as asked.
    ...(!gen3 && opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(gen3 && opts.reasoningEffort ? { thinkingConfig: { thinkingLevel: opts.reasoningEffort } } : {}),
  };
  const system = opts.schemaInPrompt ? `${opts.system}\n\nReply with ONE JSON object only, matching this JSON schema:\n${JSON.stringify(opts.schema)}` : opts.system;
  const { text, tokens, finishReason } = await geminiGenerate(opts.model, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: opts.user }] }], generationConfig });
  if (!text) throw new Error(`Gemini returned no text (finishReason ${finishReason ?? "?"}).`);
  return { text: text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim(), tokens };
}

const DAILY_AFTER_SECS = 90;
/** Longest per-minute wait we sit through (route maxDuration is 60s). */
const MINUTE_WAIT_CAP_SECS = 45;
const MINUTE_RETRIES = 2;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (m: string) => m.replace(/^openai\//, "");

// Last good result per exact request (in-memory: survives within one server
// process; serverless cold starts lose it).
const CACHE = new Map<string, unknown>();
const CACHE_MAX = 64;
function remember(key: string, value: unknown) {
  CACHE.delete(key);
  CACHE.set(key, value);
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value as string);
}

/** Cross-provider fallback chain for the daily quota (see the header). 120b is never a fallback. */
const fallbackChain = (primary: string) => (isGemini(primary) ? [FALLBACK()] : [...(process.env.GEMINI_API_KEY ? [GEMINI_MODEL()] : []), FALLBACK()]).filter((m) => m !== primary);

/** One model, waiting out its per-minute limit out loud (2 times). Null = it can't answer today: daily quota used up, or the request is larger than its limit. */
async function patiently<T>(model: string, call: (model: string) => Promise<T>, status: StatusFn): Promise<{ data: T; waited: boolean } | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return { data: await call(model), waited: attempt > 0 };
    } catch (err) {
      if (!isBusy(err) || process.env.LLM_NO_FALLBACK === "1") throw err;
      // Too large for this model's per-minute limit: waiting wouldn't help either.
      if (isDailyLimit(err) || /request too large/i.test(err.message)) return null;
      if (attempt >= MINUTE_RETRIES) throw new RouteError("High demand on the AI service right now. Please try again in a minute.", 503);
      const secs = Math.min(MINUTE_WAIT_CAP_SECS, Math.max(2, Math.ceil(retryAfterSecs(err) ?? 5)));
      for (let left = secs; left > 0; left--) {
        status(`High demand — retrying in ${left}s…`);
        await sleep(1000);
      }
    }
  }
}

/**
 * Runs `call` with the busy handling described in the header: wait and retry, then the fallback chain, then `spares`
 * (agents only: more models with a quota of their own), then `lastGood`.
 */
async function withFallback<T>(primary: string, call: (model: string) => Promise<T>, status: StatusFn, lastGood: (why: string) => T | null, spares: string[] = []): Promise<{ data: T; model: string; source: LlmSource }> {
  // 1 + 2: the primary model, with its per-minute waits.
  try {
    const res = await patiently(primary, call, status);
    if (res) return { data: res.data, model: primary, source: res.waited ? "retry" : "primary" };
  } catch (err) {
    const saved = err instanceof RouteError ? lastGood("Still high demand.") : null;
    if (saved !== null) return { data: saved, model: "cache", source: "cache" };
    throw err;
  }

  // 3: daily quota reached. The cross-provider chain, then the spare models, then the last good result.
  const why = `Today's quota for ${short(primary)} is used up.`;
  const chain = fallbackChain(primary);
  for (const fb of chain) {
    try {
      status(`${why} Answering with the backup model (${short(fb)})…`);
      return { data: await call(fb), model: fb, source: "fallback" };
    } catch (err) {
      console.warn(`LLM fallback ${fb} failed:`, err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }
  for (const model of spares.filter((m) => m !== primary && !chain.includes(m))) {
    status(`${why} Answering with ${short(model)}…`);
    const res = await patiently(model, call, status);
    if (res) return { data: res.data, model, source: "fallback" };
  }
  const saved = lastGood(why);
  if (saved !== null) return { data: saved, model: "cache", source: "cache" };
  throw new RouteError("Today's AI quota is used up and the backup models are unavailable. Please try again later.", 503);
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
  /** Tried in order when the model and its fallbacks have no quota left today. */
  spares?: string[];
  /** Cap on the answer including its reasoning (Groq only). Doubled when a cut-off answer is asked for again. */
  maxTokens?: number;
}): Promise<ExtractResult<T>> {
  const jsonSchema = strictify(z.toJSONSchema(opts.schema)) as JsonSchema;
  const status = opts.onStatus ?? (() => {});
  const key = createHash("sha256").update(`${opts.schemaName}\n${opts.system}\n${opts.user}`).digest("hex");
  const primary = opts.model ?? PRIMARY();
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
        ...(opts.maxTokens ? { max_completion_tokens: opts.maxTokens } : {}),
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

  const res = await withFallback(primary, call, status, (why) => {
    if (!CACHE.has(key)) return null;
    status(`${why} Showing the last saved result for this request.`);
    return CACHE.get(key) as T;
  }, opts.spares);
  return { ...res, usedFallback: res.source !== "primary", tokens: res.source === "cache" ? undefined : tokens };
}

// ---------- tool calling (agents) ----------

export interface ToolSpec {
  name: string;
  description: string;
  /** Arguments. Optional ones need a default: unlike structured outputs, models leave them out of tool calls, and Groq rejects that for required ones. */
  schema: z.ZodType;
}

export interface ToolTurn {
  /** The model's text when it called no tool. */
  text: string;
  call: { name: string; args: unknown } | null;
}

/** JSON schema of a tool's arguments, where fields with a default may be left out. */
function argsSchema(schema: z.ZodType): JsonSchema {
  const s = z.toJSONSchema(schema, { io: "input" }) as JsonSchema;
  delete s.$schema;
  return s;
}

/** The model's output can't be used (unknown tool, arguments that don't match): asking again usually fixes it. */
const isMalformed = (err: unknown) =>
  err instanceof z.ZodError || err instanceof SyntaxError || (err instanceof APIError && err.status === 400 && /tool_use_failed|failed_generation|json_validate_failed|tool call validation|failed to parse/i.test(err.message));

/** The tool a failed answer asked for although it can't be used now: refused by us (closed, unknown) or by Groq (not in the request). */
class WrongTool extends SyntaxError {
  constructor(readonly tool: string) {
    super(`The model called "${tool}", which it can't use now.`);
  }
}
const wrongTool = (err: unknown): string | null => (err instanceof WrongTool ? err.tool : (err instanceof APIError && /attempted to call tool '([^']+)'/.exec(err.message)?.[1]) || null);

/**
 * One model turn with native function calling: the model picks one of `tools` (or, with choice "auto" or no tools, answers in text).
 * Single-turn on purpose: earlier tool results go into `user`, so the same request works on Groq and on Gemini.
 */
export async function callTools(opts: {
  system: string;
  user: string;
  tools: ToolSpec[];
  /**
   * Tools the agent has used but may not use again (its searches are used up). They stay in the request, because Groq
   * refuses the whole answer when a model asks for a tool that isn't listed. Asking for one gets a reminder instead.
   */
  closed?: ToolSpec[];
  choice: "auto" | "required";
  onStatus?: StatusFn;
  model?: string;
  temperature?: number;
  reasoningEffort?: "low" | "medium" | "high";
  /** Tried in order when the model and its fallbacks have no quota left today. */
  spares?: string[];
  /** Cap on the answer including its reasoning (Groq only). Doubled when a cut-off answer is asked for again. */
  maxTokens?: number;
}): Promise<ToolTurn & { model: string; source: LlmSource; tokens?: number }> {
  let tokens: number | undefined;
  const parse = (name: string, args: unknown): ToolTurn["call"] => {
    // gpt-oss sometimes leaks its channel markers into the tool name.
    const clean = name.replace(/<\|.*$/, "").replace(/^functions\./, "").trim();
    const tool = opts.tools.find((t) => t.name === clean);
    if (!tool) throw new WrongTool(clean);
    return { name: clean, args: tool.schema.parse(args) };
  };

  const listed = [...opts.tools, ...(opts.closed ?? []).filter((c) => !opts.tools.some((t) => t.name === c.name))];
  const count = (n?: number) => {
    if (n !== undefined) tokens = (tokens ?? 0) + n;
  };

  const once = async (model: string, user: string, maxTokens?: number): Promise<ToolTurn> => {
    if (isGemini(model)) {
      const res = await geminiGenerate(model, {
        systemInstruction: { parts: [{ text: opts.system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        ...(listed.length
          ? {
              tools: [{ functionDeclarations: listed.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: argsSchema(t.schema) })) }],
              toolConfig: { functionCallingConfig: { mode: opts.choice === "required" ? "ANY" : "AUTO" } },
            }
          : {}),
        generationConfig: opts.reasoningEffort && /gemini-[3-9]/i.test(model) ? { thinkingConfig: { thinkingLevel: opts.reasoningEffort } } : {},
      });
      count(res.tokens);
      const fn = res.parts.find((p) => p.functionCall)?.functionCall;
      return fn ? { text: "", call: parse(fn.name, fn.args ?? {}) } : { text: res.text, call: null };
    }
    const res = await groq().chat.completions.create({
      model,
      temperature: opts.temperature ?? 0.2,
      ...(maxTokens ? { max_completion_tokens: maxTokens } : {}),
      ...(opts.reasoningEffort && /gpt-oss/.test(model) ? { reasoning_effort: opts.reasoningEffort } : {}),
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: user },
      ],
      ...(listed.length
        ? {
            tools: listed.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: argsSchema(t.schema) } })),
            tool_choice: opts.choice,
          }
        : {}),
    });
    count(res.usage?.total_tokens);
    if (res.choices[0]?.finish_reason === "length") throw new SyntaxError("The model's answer was cut off.");
    const msg = res.choices[0]?.message;
    const fn = msg?.tool_calls?.[0]?.function;
    if (fn) return { text: "", call: parse(fn.name, JSON.parse(fn.arguments || "{}")) };
    return { text: (msg?.content ?? "").replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim(), call: null };
  };
  const call = async (model: string): Promise<ToolTurn> => {
    let user = opts.user;
    for (let attempt = 0; ; attempt++) {
      try {
        const turn = await once(model, user, opts.maxTokens && opts.maxTokens * (attempt ? 2 : 1));
        if (!turn.call && (opts.choice === "required" || !turn.text)) throw new SyntaxError("The model answered without calling a tool.");
        return turn;
      } catch (err) {
        if (attempt >= 2 || !isMalformed(err)) throw err;
        const tool = wrongTool(err);
        if (tool) user = `${opts.user}\n\nYou can't use ${tool} now. ${opts.tools.length ? `Call ${opts.tools.map((t) => t.name).join(" or ")}.` : "Answer in text, without a tool."}`;
      }
    }
  };

  const { data, model, source } = await withFallback(opts.model ?? PRIMARY(), call, opts.onStatus ?? (() => {}), () => null, opts.spares);
  return { ...data, model, source, tokens };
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

export function statusStream(work: (status: StatusFn, emit: (event: { type: string; [key: string]: unknown }) => void) => Promise<Record<string, unknown>>): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
        } catch {
          // The browser went away: let the work finish.
        }
      };
      try {
        const result = await work((message) => send({ type: "status", message }), send);
        send({ type: "result", ...result });
      } catch (err) {
        const status = err instanceof RouteError ? err.status : 502;
        const message = err instanceof RouteError ? err.message : "The AI call failed.";
        if (!(err instanceof RouteError)) console.error("LLM route failed:", err instanceof Error ? err.message : err);
        send({ type: "error", error: message, status });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed by the browser.
        }
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
