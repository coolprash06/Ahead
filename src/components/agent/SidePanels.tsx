"use client";

// The two panels that make the agents' work visible: the live plan and the step-by-step trace.

import { useEffect, useRef } from "react";
import { AGENT_OF, type Agent, type Plan, type PlanDiff, type Task, type TaskStatus, type TraceEvent } from "@/lib/agents/types";
import { Chip } from "../ui";

const STATUS: Record<TaskStatus, { label: string; tone: "plain" | "cyan" | "green" | "red" | "amber" }> = {
  pending: { label: "pending", tone: "plain" },
  running: { label: "running…", tone: "cyan" },
  done: { label: "done", tone: "green" },
  failed: { label: "failed", tone: "red" },
  skipped: { label: "skipped", tone: "amber" },
};

const WHO: Record<TraceEvent["who"], { label: string; cls: string }> = {
  planner: { label: "Planner", cls: "bg-gold text-ink" },
  class_analyst: { label: "Class Analyst", cls: "bg-dirt text-white" },
  resource_analyst: { label: "Resource Analyst", cls: "bg-diamond text-ink" },
  matcher: { label: "Matcher", cls: "bg-indigo-200 text-ink" },
  tutor: { label: "Tutor", cls: "bg-grass text-white" },
  verifier: { label: "Verifier", cls: "bg-redstone text-white" },
  web_validator: { label: "Web Validator", cls: "bg-amber-200 text-ink" },
  tool: { label: "Tool", cls: "bg-zinc-200 text-ink" },
  student: { label: "You", cls: "bg-ink text-paper" },
};
export const AgentTag = ({ who }: { who: TraceEvent["who"] }) => <span className={`inline-block shrink-0 border-2 border-black px-1.5 text-xs font-bold ${WHO[who].cls}`}>{WHO[who].label}</span>;

export function TaskRow({ task, agent = AGENT_OF[task.kind] }: { task: Task; agent?: Agent }) {
  const status = STATUS[task.status];
  return (
    <div className={`min-w-0 text-sm ${task.status === "running" ? "animate-pulse" : ""}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-xs text-zinc-500">{task.id}</span>
        <AgentTag who={agent} />
        {task.kind === "teach" && <AgentTag who="verifier" />}
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <p className={`mt-0.5 font-semibold ${task.status === "skipped" ? "line-through opacity-60" : ""}`}>{task.title}</p>
      {(task.dependsOn.length > 0 || task.note) && (
        <p className="text-xs text-zinc-600">
          {task.dependsOn.length > 0 && <>after {task.dependsOn.join(", ")}</>}
          {task.dependsOn.length > 0 && task.note && " · "}
          {task.note}
        </p>
      )}
    </div>
  );
}

export function DiffLines({ diff }: { diff: PlanDiff }) {
  return (
    <ul className="space-y-0.5 text-xs">
      {diff.kept.length > 0 && <li className="text-zinc-600">Kept: {diff.kept.join("; ")}</li>}
      {diff.added.length > 0 && <li className="text-emerald-800">+ {diff.added.join("; ")}</li>}
      {diff.removed.length > 0 && <li className="text-red-800">− {diff.removed.join("; ")}</li>}
    </ul>
  );
}

export function PlanPanel({ plan }: { plan: Plan | null }) {
  const done = plan?.tasks.filter((t) => t.status === "done").length ?? 0;
  return (
    <details open className="panel min-h-0 shrink-0 p-3 lg:max-h-[45%] lg:overflow-y-auto">
      <summary className="cursor-pointer font-pixel text-xs">Plan{plan ? `${plan.version ? ` v${plan.version}` : ""} · ${done}/${plan.tasks.length} done` : ""}</summary>
      <div className="mt-2 space-y-2">
        {plan ? (
          <>
            <p className="text-xs text-zinc-600">{plan.goal}</p>
            {plan.version === 0 && <p className="text-xs text-zinc-600">Reading and checking only. The lesson plan comes next, for your approval.</p>}
            <ol className="space-y-2" aria-live="polite">
              {plan.tasks.map((t) => (
                <li key={t.id} className="border-l-4 border-black pl-2">
                  <TaskRow task={t} />
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="text-sm text-zinc-600">No approved plan yet. The Planner proposes one after your first message.</p>
        )}
      </div>
    </details>
  );
}

const TYPE: Record<TraceEvent["type"], string> = { decision: "decides", tool_call: "calls tool", tool_result: "result", tool_error: "failed", plan: "plan", approval: "approval" };

export function TracePanel({ trace }: { trace: TraceEvent[] }) {
  const box = useRef<HTMLDivElement>(null);
  const tokens = trace.reduce((sum, e) => sum + (e.tokens ?? 0), 0);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [trace.length]);
  return (
    <details open className="panel flex min-h-0 flex-col p-3 lg:flex-1 lg:[&::details-content]:min-h-0 lg:[&::details-content]:flex-1">
      <summary className="cursor-pointer font-pixel text-xs">Agent trace · {trace.length} steps{tokens > 0 && ` · ${(tokens / 1000).toFixed(1)}k tokens`}</summary>
      <div ref={box} className="mt-2 max-h-[60dvh] overflow-y-auto lg:h-full lg:max-h-none">
        {trace.length === 0 && <p className="text-sm text-zinc-600">Every decision, tool call, result and approval shows up here as it happens.</p>}
        <ol className="space-y-2">
          {trace.map((e, i) => (
            <li key={e.id} className={`border-l-4 pl-2 text-xs ${e.type === "tool_error" ? "border-redstone" : e.type === "plan" ? "border-gold" : e.type === "approval" ? "border-grass" : "border-zinc-300"}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-zinc-500">{i + 1}</span>
                <AgentTag who={e.who} />
                <span className="font-semibold">{TYPE[e.type]}</span>
                {e.tool && <code className="bg-zinc-100 px-1">{e.tool}</code>}
                {e.taskId && <span className="text-zinc-500">{e.taskId}</span>}
              </div>
              <p className={`mt-0.5 [overflow-wrap:anywhere] ${e.type === "tool_error" ? "text-red-800" : ""}`}>{e.text}</p>
              {e.args !== undefined && (
                <details>
                  <summary className="cursor-pointer text-zinc-600">{e.type === "tool_call" ? "arguments" : "details"}</summary>
                  <pre className="overflow-x-auto whitespace-pre-wrap bg-zinc-100 p-1.5 [overflow-wrap:anywhere]">{JSON.stringify(e.args, null, 1)}</pre>
                </details>
              )}
              {(e.model || e.ms !== undefined) && (
                <p className="text-zinc-500">
                  {e.model?.replace(/^openai\//, "")}
                  {e.model && e.ms !== undefined && " · "}
                  {e.ms !== undefined && `${(e.ms / 1000).toFixed(1)} s`}
                  {e.tokens !== undefined && ` · ${e.tokens} tokens`}
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
