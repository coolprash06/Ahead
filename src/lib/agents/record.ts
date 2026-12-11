// With DEMO_MODE=1, every session on the Agent Lessons screen is saved to eval/out/demo/ (never committed) after each
// turn: all pauses with the student's answers, and the full trace. `npm run eval:agents -- --demo` then runs the eval
// checks on the last one, without any AI call: one live session is evidence for several scenarios.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadView, type TurnInput } from "./session";
import type { Student } from "./state";
import type { AgentView, Pause, Plan, Reply } from "./types";

/** A pause with the student's answer (null = none), the plan, and how long the trace was at that moment. */
export interface Answered {
  pause: Pause;
  reply: Reply | null;
  traceLength: number;
  plan: Plan | null;
}
export interface Recording {
  startedAt: string;
  updatedAt: string;
  request: string;
  notes: string | null;
  /** Anything that was forced or planted through the environment, so that it can't go unnoticed. */
  env: string[];
  errors: string[];
  pauses: Answered[];
  view: AgentView | null;
}

export const recordingsDir = () => process.env.AGENT_RECORD_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "eval", "out", "demo");

/** Runs one turn and adds it to the session's recording. A recording that can't be written never stops the session. */
export async function recorded(threadId: string, input: TurnInput, student: Student, run: () => Promise<AgentView>): Promise<AgentView> {
  if (process.env.DEMO_MODE !== "1") return run();
  const file = path.join(recordingsDir(), `${threadId}.json`);
  const now = () => new Date().toISOString();
  const rec = await readFile(file, "utf8")
    .then((x) => JSON.parse(x) as Recording)
    .catch((): Recording => ({ startedAt: now(), updatedAt: now(), request: input.type === "say" ? input.text : "", notes: null, env: [], errors: [], pauses: [], view: null }));
  rec.notes = student.notes.trim() || rec.notes;
  rec.env = [...new Set([...rec.env, ...["FORCE_TOOL_FAILURE", "INJECT_TUTOR_CLAIM"].flatMap((k) => (process.env[k] ? [`${k}=${process.env[k]}`] : []))])];
  const before = await loadView(threadId);
  const reply: Reply | null = input.type === "say" ? { action: "message", text: input.text } : input.type === "reply" ? input.reply : null;
  if (before?.pause && reply) {
    // The same pause again, after an answer that didn't get through: the last answer counts.
    rec.pauses = rec.pauses.filter((p) => p.traceLength !== before.trace.length || p.pause.kind !== before.pause!.kind);
    rec.pauses.push({ pause: before.pause, reply, traceLength: before.trace.length, plan: before.plan });
  }
  try {
    const view = await run();
    rec.view = view;
    return view;
  } catch (err) {
    rec.errors.push(err instanceof Error ? err.message : String(err));
    rec.view = await loadView(threadId).catch(() => null);
    throw err;
  } finally {
    rec.updatedAt = now();
    try {
      await mkdir(recordingsDir(), { recursive: true });
      await writeFile(file, JSON.stringify(rec));
    } catch (err) {
      console.warn("Couldn't record the session:", err instanceof Error ? err.message : err);
    }
  }
}
