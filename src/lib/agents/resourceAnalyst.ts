// Resource Analyst: retrieval over the textbook and slides. It decides what to search for (from the Class Analyst's
// topics, when there are any), searches again if something important is missing, and hands over cited passages.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { z } from "zod";
import { callTools } from "../llm";
import { cached, save } from "./cache";
import { modelFor, evidenceBlock, fail, finish, Log, MAX_TOKENS, maySearch, pick, runningTask, type State } from "./state";
import { limits } from "./scope";
import { KB_SEARCH, REPORT_RESOURCES } from "./tools";
import type { ResourceReport } from "./types";

export async function resourceAnalyst(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  const task = runningTask(s);
  const failTask = (err: unknown) => {
    const error = log.failed({ who: "resource_analyst", taskId: task.id }, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  };
  const found = [...new Set(s.toolNotes.flatMap((x) => x.evidence))];
  const searches = s.toolNotes.length;
  const mayAgain = maySearch(s, limits().searches);
  const tools = [...(mayAgain ? [KB_SEARCH] : []), ...(searches ? [REPORT_RESOURCES] : [])];
  const topics = s.classReport?.topics ?? [];

  // What was searched depends on whether the Class Analyst has covered lectures and notes.
  const depends = topics.length ? "with class report" : "alone";
  if (!searches) {
    const hit = await cached<ResourceReport>("resources", task.brief, s.student, depends, s.evidence, (r, n) => ({ ...r, topics: r.topics.map((t) => ({ ...t, evidence: t.evidence.map(n) })) }));
    if (hit) {
      const passages = new Set(hit.report.topics.flatMap((t) => t.evidence)).size;
      log.step({ who: "resource_analyst", type: "decision", text: `This topic was searched before and the material hasn't changed: reuses the saved report (${passages} passages, no AI call)`, args: { topics: hit.report.topics.map((t) => t.title) }, taskId: task.id });
      return new Command({ goto: "planner", update: { ...finish(s, task, `${passages} passages for ${hit.report.topics.length} topics (saved report)`), evidence: hit.evidence, resourceReport: hit.report, trace: log.trace } });
    }
  }

  const system = [
    "You are the Resource Analyst of an AI tutor. You find passages in the course's textbook and slides; other agents teach from them and can use nothing else. Call exactly one tool per turn.",
    // Only what is possible on this turn: a tool that is mentioned but not offered gets called anyway.
    searches
      ? `Now: report_resources. A passage is relevant if it helps teach part of a topic; one that only mentions it in passing is not. Report only what the passages say. ${mayAgain ? "Only if they miss something important: knowledge_base_search once more, with clearly different words." : "You have no searches left."}`
      : "Now: knowledge_base_search, with one query for each topic.",
  ].join("\n");
  const user = [
    `Subject: ${task.brief}`,
    topics.length ? `Topics of the lecture, from the Class Analyst:\n${topics.map((t) => `- ${t.title}: ${t.summary}`).join("\n")}` : "",
    s.toolNotes.length ? `Your searches so far:\n${s.toolNotes.map((x) => `- ${JSON.stringify(x.args)} → ${x.result}`).join("\n")}` : "You haven't searched yet.",
    found.length ? evidenceBlock(pick(s, found), 75) : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  log.status("Resource Analyst: searching the textbook…");
  const started = Date.now();
  try {
    const res = await callTools({ system, user, tools, closed: searches && !mayAgain ? [KB_SEARCH] : [], choice: "required", onStatus: log.status, ...modelFor("resource_analyst"), reasoningEffort: "low", maxTokens: searches ? MAX_TOKENS.report : MAX_TOKENS.search });
    const { name, args } = res.call!;
    const meta = { who: "resource_analyst" as const, taskId: task.id, model: res.model, tokens: res.tokens, ms: Date.now() - started };
    if (name === KB_SEARCH.name) {
      log.step({ ...meta, type: "decision", text: searches ? "Something is still missing: searches again" : `Plans its search${topics.length ? " from the lecture's topics" : ""}` });
      return new Command({ goto: "tools", update: { call: { agent: "resource_analyst", name, args: args as Record<string, unknown> }, trace: log.trace } });
    }
    const r = args as z.infer<typeof REPORT_RESOURCES.schema>;
    const report: ResourceReport = {
      topics: r.topics.map((t) => ({ title: t.title, summary: t.summary, evidence: [...new Set(t.ids)].filter((x) => found.includes(x)).slice(0, 4) })).filter((t) => t.evidence.length),
      missing: r.missing,
    };
    const used = new Set(report.topics.flatMap((t) => t.evidence)).size;
    log.step({ ...meta, type: "tool_call", tool: name, args: { topics: report.topics.map((t) => `${t.title} ${t.evidence.map((x) => `[${x}]`).join("")}`), missing: report.missing }, text: `${used} of ${found.length} passages are relevant${report.missing ? `; missing: ${report.missing}` : ""}` });
    // The lecture alone can carry a lesson; without it, there is nothing to teach from.
    if (!used && topics.length) return new Command({ goto: "planner", update: { ...finish(s, task, "The textbook doesn't cover this"), resourceReport: { topics: [], missing: "everything: the textbook doesn't cover this subject" }, trace: log.trace } });
    if (!used) return failTask(new Error("Nothing relevant was found in the course material."));
    const kept = new Set(report.topics.flatMap((t) => t.evidence));
    await save("resources", task.brief, s.student, depends, s.evidence.filter((e) => kept.has(e.n)), report);
    return new Command({ goto: "planner", update: { ...finish(s, task, `${used} passages for ${report.topics.length} topics`), resourceReport: report, trace: log.trace } });
  } catch (err) {
    return failTask(err);
  }
}
