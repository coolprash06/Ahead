// Plan bookkeeping, in plain code: the Planner's LLM proposes tasks, this makes sure they form a plan that can run.

import { PREP_KINDS, type MapTopic, type Plan, type PlanDiff, type PrepKind, type Task, type TaskKind } from "./types";

export interface DraftTask {
  id: string;
  title: string;
  kind: "teach" | "export";
  brief: string;
  topics: string[];
  depends_on: string[];
}

const MAX_OPEN_TASKS = 8;
export const isOpen = (t: Task) => t.status === "pending" || t.status === "running";
const isSettled = (t: Task) => t.status === "done" || t.status === "skipped" || (t.status === "failed" && !!t.handled);
export const isPrep = (t: Pick<Task, "kind">) => (PREP_KINDS as readonly string[]).includes(t.kind);
/** Checks belong to what is on the screen right now: they run before anything else. */
export const isCheck = (t: Pick<Task, "kind">) => t.kind === "check" || t.kind === "web_check";

const ready = (plan: Plan) => plan.tasks.filter((t) => t.status === "pending" && t.dependsOn.every((id) => isSettled(plan.tasks.find((x) => x.id === id)!)));
/** The first task that can start: pending, with everything it depends on settled. Checks go first, then preparation. */
export function nextTask(plan: Plan): Task | null {
  const can = ready(plan);
  return can.find(isCheck) ?? can.find(isPrep) ?? can[0] ?? null;
}

export const setTask = (plan: Plan, id: string, patch: Partial<Task>): Plan => ({ ...plan, tasks: plan.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) });

/** The ids a task builds on, directly or not. */
export function ancestors(plan: Plan, id: string): Set<string> {
  const out = new Set<string>();
  const visit = (x: string) => {
    for (const d of plan.tasks.find((t) => t.id === x)?.dependsOn ?? []) if (!out.has(d)) {
      out.add(d);
      visit(d);
    }
  };
  visit(id);
  return out;
}

function freshIds(used: string[]) {
  const taken = new Set(used);
  let count = 0;
  return () => {
    do count++;
    while (taken.has(`t${count}`));
    taken.add(`t${count}`);
    return `t${count}`;
  };
}
const task = (id: string, kind: TaskKind, title: string, brief: string, dependsOn: string[] = [], topics: string[] = []): Task => ({ id, title: title.trim().slice(0, 110), kind, brief: brief.trim().slice(0, 600) || title, topics, dependsOn, status: "pending", attempts: 0, note: null });

/** Work that was cut off in the middle starts again later. */
const restart = (tasks: Task[]) => tasks.map((t) => (t.status === "running" ? { ...t, status: "pending" as const } : t));
const EMPTY: Plan = { version: 0, goal: "", reason: "", tasks: [] };

const PREP_TITLE: Record<PrepKind, string> = { class: "Read the lecture and my notes", resources: "Search the textbook", match: "Match notes, lecture and textbook" };

/** Adds the preparation the Planner asked for, in front of everything that is still open. */
export function addPreparation(base: Plan | null, kinds: PrepKind[], subject: string): Plan {
  const plan = base ?? { ...EMPTY, goal: subject };
  const id = freshIds(plan.tasks.map((t) => t.id));
  const added: Task[] = [];
  // Always in this order: the textbook search uses the lecture's topics, and matching needs both.
  for (const kind of PREP_KINDS) if (kinds.includes(kind)) added.push(task(id(), kind, `${PREP_TITLE[kind]}: ${subject}`, subject, added.map((t) => t.id)));
  const open = plan.tasks.filter((t) => isOpen(t) && !isPrep(t));
  return { ...plan, tasks: [...plan.tasks.filter((t) => !isOpen(t)), ...added, ...restart(open)] };
}

/** Adds one check in front of everything that is still open. `avoid`: ids a proposed plan already uses. */
export function addCheck(base: Plan | null, kind: "check" | "web_check", claim: string, after: string[] = [], avoid: string[] = []): Plan {
  const plan = base ?? { ...EMPTY, goal: "Check a claim" };
  const id = freshIds([...plan.tasks.map((t) => t.id), ...avoid])();
  const title = `${kind === "check" ? "Check" : "Check on the web"}: ${claim}`;
  return { ...plan, tasks: [...plan.tasks.filter((t) => !isOpen(t)), task(id, kind, title, claim, after), ...restart(plan.tasks.filter(isOpen))] };
}

/**
 * The Planner's draft as a runnable next version of `base`. Finished work is always kept: only tasks that
 * haven't finished are replaced. Unknown and circular dependencies are dropped, ids stay unique, and every
 * section builds on the preparation and on topics that are in the topic map.
 */
export function buildPlan(draft: DraftTask[], base: Plan | null, map: MapTopic[], goal: string, reason: string, version: number): Plan {
  const kept = (base?.tasks ?? []).filter((t) => !isOpen(t)).map((t) => (t.status === "failed" ? { ...t, handled: true } : t));
  const open = new Map((base?.tasks ?? []).filter(isOpen).map((t) => [t.id, t]));
  const freshId = freshIds([...kept.map((t) => t.id), ...open.keys()]);

  // The draft may list finished tasks again (ignored), or reuse a finished task's id for new work (gets its own id).
  const ids = new Map(kept.map((t) => [t.id, t.id]));
  const isRepeat = (d: DraftTask) => kept.some((t) => t.id === d.id && t.kind === d.kind && t.title.toLowerCase() === d.title.trim().toLowerCase() && t.status !== "failed");
  const named = draft
    .filter((d) => d.title.trim() && !isRepeat(d))
    .slice(0, MAX_OPEN_TASKS)
    .map((d) => {
      const id = open.get(d.id)?.kind === d.kind && ![...ids.values()].includes(d.id) ? d.id : freshId();
      ids.set(d.id, id);
      return { ...d, newId: id };
    });
  const prepared = kept.filter((t) => isPrep(t) && t.status === "done").at(-1)?.id;
  const fresh = named.map((d) => {
    const known = d.topics.filter((id) => map.some((m) => m.id === id));
    const words = new Set(d.title.toLowerCase().match(/[a-z0-9]{4,}/g));
    const byTitle = map.filter((m) => m.title.toLowerCase().match(/[a-z0-9]{4,}/g)?.some((w) => words.has(w))).map((m) => m.id);
    const topics = d.kind === "export" ? [] : known.length ? known : byTitle.length ? byTitle : map.map((m) => m.id);
    const deps = [...new Set(d.depends_on.map((x) => ids.get(x) ?? ""))].filter((x) => x && x !== d.newId);
    return task(d.newId, d.kind, d.title, d.brief, d.kind === "teach" && prepared && !deps.includes(prepared) ? [prepared, ...deps] : deps, topics);
  });
  // Checks that haven't run yet stay: they are about something already taught.
  const plan: Plan = { version, goal, reason, tasks: [...kept, ...restart([...open.values()].filter(isCheck)), ...fresh] };
  breakCycles(plan);
  const taught = plan.tasks.filter((t) => t.kind === "teach" && (t.status === "done" || t.status === "pending"));
  for (const t of plan.tasks) if (t.kind === "export" && t.status === "pending") t.dependsOn = [...new Set([...t.dependsOn, ...taught.map((x) => x.id)])];
  // Nothing to put in the notes.
  return taught.length || plan.tasks.some((t) => isCheck(t) && t.status === "done") ? plan : dropTasks(plan, plan.tasks.filter((t) => t.kind === "export").map((t) => t.id));
}

function breakCycles(plan: Plan) {
  const seen = new Set<string>();
  const left = new Set(plan.tasks);
  while (left.size) {
    const free = [...left].filter((t) => t.dependsOn.every((d) => seen.has(d)));
    if (!free.length) {
      const t = [...left][0]!;
      t.dependsOn = t.dependsOn.filter((d) => seen.has(d));
      continue;
    }
    for (const t of free) {
      seen.add(t.id);
      left.delete(t);
    }
  }
}

/** Without these tasks; what depended on them now depends on what they depended on. */
export function dropTasks(plan: Plan, ids: string[]): Plan {
  let tasks = plan.tasks;
  for (const id of ids) {
    const gone = tasks.find((t) => t.id === id && isOpen(t));
    if (!gone) continue;
    tasks = tasks.filter((t) => t !== gone).map((t) => (t.dependsOn.includes(id) ? { ...t, dependsOn: [...new Set([...t.dependsOn.filter((d) => d !== id), ...gone.dependsOn])] } : t));
  }
  return { ...plan, tasks };
}

/** What changed for the student, by task title. Null while nothing has been approved before. */
export function diffPlans(from: Plan | null, to: Plan): PlanDiff | null {
  if (!from?.version) return null;
  const before = new Map(from.tasks.map((t) => [t.id, t]));
  const same = (t: Task) => before.get(t.id)?.title === t.title && before.get(t.id)?.brief === t.brief;
  return {
    kept: to.tasks.filter(same).map((t) => t.title),
    added: to.tasks.filter((t) => !same(t)).map((t) => t.title),
    removed: from.tasks.filter((t) => isOpen(t) && !to.tasks.some((x) => x.id === t.id && same(x))).map((t) => t.title),
  };
}

export const planLines = (plan: Plan) => plan.tasks.map((t) => `${t.id} [${t.status}] ${t.kind}: ${t.title}${t.topics.length ? ` {${t.topics.join(", ")}}` : ""}${t.dependsOn.length ? ` (after ${t.dependsOn.join(", ")})` : ""}${t.note ? ` - ${t.note}` : ""}`).join("\n");
