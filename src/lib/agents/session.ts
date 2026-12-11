// One turn of an agent session: start, answer a pause, or continue after an error. Used by /api/agent and the evals.

import { Command } from "@langchain/langgraph";
import { RouteError } from "../llm";
import { graph, sessions } from "./graph";
import { Log, type State, type Student } from "./state";
import type { AgentView, Pause, Reply } from "./types";

const MAX_SESSIONS = 20;
/** Steps in one turn before LangGraph stops a loop. */
const MAX_STEPS = 60;

const shared = globalThis as typeof globalThis & { aheadAgentThreads?: Map<string, { busy: boolean }> };
const threads = () => (shared.aheadAgentThreads ??= new Map());
const configOf = (threadId: string) => ({ configurable: { thread_id: threadId }, recursionLimit: MAX_STEPS });

/** The session as the client sees it, or null if the server doesn't know it (any more). */
export async function loadView(threadId: string): Promise<AgentView | null> {
  const snapshot = await graph.getState(configOf(threadId));
  const s = snapshot.values as State;
  if (!s.feed) return null;
  const pause = snapshot.tasks.flatMap((t) => t.interrupts)[0]?.value as Pause | undefined;
  return {
    threadId,
    goal: s.goal,
    plan: s.plan,
    feed: s.feed,
    trace: s.trace,
    // The full passages stay on the server: the client shows the excerpt and opens the source itself.
    evidence: s.evidence.map((e) => ({ ...e, text: "" })),
    pause: pause ?? null,
    interrupted: !pause && snapshot.next.length > 0,
  };
}

/** "start" begins a session in the middle, with work that is already done. For the evals only: the API doesn't accept it. */
export type TurnInput = { type: "say"; text: string } | { type: "reply"; reply: Reply } | { type: "continue" } | { type: "start"; state: Partial<State> };
export type TurnEvent = { type: string; [key: string]: unknown };

export async function runTurn(threadId: string, input: TurnInput, student: Student, emit: (event: TurnEvent) => void): Promise<AgentView> {
  const known = threads();
  if (known.get(threadId)?.busy) throw new RouteError("The agents are still working on your last message.", 409);
  known.delete(threadId);
  known.set(threadId, { busy: true });
  try {
    for (const [id, t] of known) {
      if (known.size <= MAX_SESSIONS) break;
      if (t.busy) continue;
      known.delete(id);
      await sessions.deleteThread(id);
    }
    const config = configOf(threadId);
    const before = await loadView(threadId);
    const gone = () => new RouteError("This session is no longer on the server (it restarted). Start a new one.", 410);

    let next: Command | Partial<State> | null;
    if (input.type === "start") next = { ...input.state, student };
    else if (input.type === "continue") {
      if (!before) throw gone();
      if (before.pause) return before;
      // Null = run the step that didn't finish. (An updateState() here would replace it.)
      next = null;
    } else if (before?.pause) {
      const reply: Reply = input.type === "say" ? { action: "message", text: input.text } : input.reply;
      next = new Command({ resume: reply, update: { student } });
    } else {
      if (input.type !== "say") throw before ? new RouteError("There's nothing to answer right now.", 409) : gone();
      const log = new Log({});
      log.say({ kind: "student", text: input.text });
      next = { student, inbox: input.text, feed: log.feed, asked: 0 };
    }

    const stream = await graph.stream(next as Parameters<typeof graph.stream>[0], { ...config, streamMode: ["custom", "values"] });
    for await (const [mode, chunk] of stream as AsyncIterable<[string, unknown]>) {
      if (mode === "custom") emit(chunk as TurnEvent);
      else {
        // After every step: the plan with its task statuses, and what is new in the feed.
        const s = chunk as State;
        if (s.feed) emit({ type: "progress", plan: s.plan, feed: s.feed, evidence: s.evidence.map((e) => ({ ...e, text: "" })) });
      }
    }
    return (await loadView(threadId))!;
  } finally {
    known.set(threadId, { busy: false });
  }
}
