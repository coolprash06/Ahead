// Matcher: joins the Class Analyst's and the Resource Analyst's reports into one cited topic map. It shows where the
// student's notes fall short, and flags statements that can't both be true. May search once more for a blind spot.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { callTools } from "../llm";
import { modelFor, evidenceBlock, fail, finish, Log, MAX_TOKENS, pick, runningTask, type State } from "./state";
import { limits } from "./scope";
import { KB_SEARCH, SUBMIT_MAP } from "./tools";
import type { Conflict, MapTopic } from "./types";

const marks = (ns: number[]) => ns.map((n) => `[${n}]`).join("");

/** Share of the words of `a` that are also in `b`. */
function overlap(a: string, b: string): number {
  const words = (x: string) => x.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const other = new Set(words(b));
  return words(a).filter((w) => other.has(w)).length / Math.max(1, words(a).length);
}

/** New topics get the next free ids; an older topic with the same title is replaced. */
export function extendMap(map: MapTopic[], topics: Omit<MapTopic, "id">[]): MapTopic[] {
  const old = map.filter((m) => !topics.some((t) => t.title.toLowerCase() === m.title.toLowerCase()));
  const next = Math.max(0, ...map.map((m) => Number(m.id.slice(1)))) + 1;
  return [...old, ...topics.map((t, i) => ({ ...t, id: `m${next + i}` }))];
}

export async function matcher(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  const task = runningTask(s);
  const { classReport: lesson, resourceReport: resources } = s;
  const extra = [...new Set(s.toolNotes.flatMap((x) => x.evidence))];
  const passages = [...new Set([...(resources?.topics ?? []).flatMap((t) => t.evidence), ...extra])];
  const known = new Set([...passages, ...(lesson ? [...lesson.topics.flatMap((t) => t.evidence), ...lesson.gaps.map((g) => g.n), ...lesson.noteClaims.map((c) => c.n)] : [])]);
  const searched = s.toolNotes.length > 0 || !limits().matcherSearch;

  const pending = s.conflicts.filter((c) => c.choice === null);

  const system = [
    "You are the Matcher of an AI tutor. You merge two reports (lecture + student's notes, and textbook) into ONE topic map for planning a lesson. Use only what the reports and passages say. Call exactly one tool.",
    `- Merge topics that are about the same thing: ${limits().short ? "2-3" : "3-5"} topics, each with passages from as many sources as possible.`,
    "- Compare EVERY fact from the student's notes with the textbook passages and the lecture. If both can't be true (a different number, size, definition or recommendation), it is a conflict: list it, whichever you believe. A missing detail or other wording is a gap, not a conflict.",
    lesson && pending.length ? "- For every contradiction already found between notes and lecture: if a textbook passage settles it too, list it again with the textbook passage as b_id." : "",
    searched ? "" : "- Only if an important lecture topic or a fact of the notes has no textbook passage at all, call knowledge_base_search once for it. Otherwise submit right away.",
  ]
    .filter(Boolean)
    .join("\n");
  const user = [
    `Subject: ${task.brief}`,
    lesson
      ? [
          `LECTURE AND NOTES\nTopics:\n${lesson.topics.map((t) => `- ${t.title}: ${t.summary} ${marks(t.evidence)}`).join("\n")}`,
          `Facts in the student's notes:\n${lesson.noteClaims.map((c) => `- "${c.claim}" [${c.n}]`).join("\n") || "- none"}`,
          pending.length ? `Contradictions already found:\n${pending.map((c) => `- ${c.topic}: notes [${c.a}] "${c.aClaim}" vs lecture [${c.b}] "${c.bClaim}"`).join("\n")}` : "",
          `In the lecture but not in the notes:\n${lesson.gaps.map((g) => `- ${g.point} [${g.n}]`).join("\n") || "- nothing"}`,
        ]
          .filter(Boolean)
          .join("\n")
      : "LECTURE AND NOTES: no report.",
    `TEXTBOOK\n${resources ? resources.topics.map((t) => `- ${t.title}: ${t.summary} ${marks(t.evidence)}`).join("\n") + (resources.missing ? `\nNot found: ${resources.missing}` : "") : "no report"}`,
    passages.length ? evidenceBlock(pick(s, passages), 80) : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  log.status("Matcher: comparing your notes, the lecture and the textbook…");
  const started = Date.now();
  try {
    const res = await callTools({ system, user, tools: searched ? [SUBMIT_MAP] : [SUBMIT_MAP, KB_SEARCH], closed: s.toolNotes.length ? [KB_SEARCH] : [], choice: "required", onStatus: log.status, ...modelFor("matcher"), reasoningEffort: "low", maxTokens: MAX_TOKENS.map });
    const { name, args } = res.call!;
    const meta = { who: "matcher" as const, taskId: task.id, model: res.model, tokens: res.tokens, ms: Date.now() - started };
    if (name === KB_SEARCH.name) {
      log.step({ ...meta, type: "decision", text: "Wants more evidence before it can match the sources" });
      return new Command({ goto: "tools", update: { call: { agent: "matcher", name, args: args as Record<string, unknown> }, trace: log.trace } });
    }
    const r = args as z.infer<typeof SUBMIT_MAP.schema>;
    const topics = r.topics
      .map((t) => ({ title: t.title, summary: t.summary, evidence: [...new Set(t.ids)].filter((x) => known.has(x)).slice(0, 6), inNotes: lesson ? t.in_notes : null, gap: lesson ? t.gap : null }))
      .filter((t) => t.evidence.length);
    if (!topics.length) throw new Error("No topic could be backed by a passage.");
    const source = (x: number) => s.evidence.find((e) => e.n === x)?.source;
    const same = (a: Conflict, x: { a_id: number; b_id: number }) => [a.a, a.b].sort().join() === [x.a_id, x.b_id].sort().join();
    const fresh: Conflict[] = r.conflicts
      .filter((c) => known.has(c.a_id) && known.has(c.b_id) && source(c.a_id) !== source(c.b_id) && !s.conflicts.some((x) => same(x, c)))
      .map((c) => ({ id: crypto.randomUUID(), topic: c.topic, a: c.a_id, aClaim: c.a_claim, b: c.b_id, bClaim: c.b_claim, choice: null }));
    // The same statement of the notes, now against the textbook: one question for the student, with the page that settles it.
    const replaced = (x: Conflict) => fresh.some((c) => c.a === x.a && x.choice === null && overlap(c.aClaim, x.aClaim) > 0.5);
    const conflicts = [...s.conflicts.filter((x) => !replaced(x)), ...fresh];
    // Both sides of a conflict belong to some topic, so that the Tutor gets them.
    for (const c of fresh) {
      const t = topics.find((x) => x.evidence.includes(c.a) || x.evidence.includes(c.b)) ?? topics[0]!;
      t.evidence = [...new Set([...t.evidence, c.a, c.b])];
    }
    const map = extendMap(s.map, topics);
    const added = map.slice(-topics.length);
    log.step({ ...meta, type: "tool_call", tool: name, args: { topics: added.map((t) => `${t.id} ${t.title} ${marks(t.evidence)} (notes: ${t.inNotes ?? "not checked"})`), conflicts: fresh.map((c) => `[${c.a}] ${c.aClaim} ↔ [${c.b}] ${c.bClaim}`) }, text: `Topic map: ${added.length} topics, ${added.filter((t) => t.gap).length} gaps in the notes, ${fresh.length} conflicts` });
    log.say({ kind: "map", topics: added, conflicts: conflicts.filter((c) => c.choice === null) });
    return new Command({ goto: "planner", update: { ...finish(s, task, `${added.length} topics${fresh.length ? `, ${fresh.length} conflict${fresh.length === 1 ? "" : "s"}` : ""}`), map, conflicts, trace: log.trace, feed: log.feed } });
  } catch (err) {
    const error = log.failed({ who: "matcher", taskId: task.id }, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  }
}
