"use client";

// Top right of the Study screen: the twin in short (how the student learns,
// weak topics) and their level on the topics they touched last.

import Link from "next/link";
import { TOPIC_NAMES } from "@/lib/rag/courses";
import { approachSummary, LEVELS, recentTopics, STYLE_LABEL, topicLevel, weakTopics, type ExplanationStyle, type Level, type Twin } from "@/lib/twin";
import { TwinStage } from "./twin3d/TwinStage";
import { SegmentedBar } from "./ui";

const LEVEL_BAR: Record<Level, string> = { beginner: "#d7263d", intermediate: "#f2b705", advanced: "#5da130" };
const SHOWN_TOPICS = 5;

const names = (xs: string[]) => `${xs.slice(0, 2).join(", ")}${xs.length > 2 ? ` +${xs.length - 2}` : ""}`;
const labels = (xs: ExplanationStyle[]) => xs.map((x) => STYLE_LABEL[x]).join(", ");

export function ProfileCard({ twin }: { twin: Twin }) {
  const { worked, failed } = approachSummary(twin);
  const { styles, depth } = twin.learning;
  const weak = weakTopics(twin);
  const recent = recentTopics(twin).slice(0, SHOWN_TOPICS);
  const learns = [labels(styles), depth && `${depth} answers`].filter(Boolean).join("; ");

  return (
    <section className="panel flex flex-col text-xs lg:max-h-full lg:overflow-y-auto">
      <Link href="/twin" title="Open Your Twin" className="flex shrink-0 gap-3 border-b-[3px] border-black p-3 focus-visible:outline-4 focus-visible:outline-gold">
        <TwinStage compact />
        <div className="min-w-0 space-y-1.5">
          <h2 className="font-pixel text-xs">Your Twin</h2>
          <p className="text-zinc-600">What Ahead knows about how you learn.</p>
          <p className="font-bold underline underline-offset-2">Open →</p>
        </div>
      </Link>

      <div className="shrink-0 space-y-1 border-b-[3px] border-black p-3 text-zinc-600 [&_strong]:text-zinc-900">
        <p>
          <strong>Learns by</strong> {learns || "not known yet"}
        </p>
        {worked.length > 0 && (
          <p>
            <strong>Works</strong> <span className="text-emerald-700">{labels(worked)}</span>
          </p>
        )}
        {failed.length > 0 && (
          <p>
            <strong>Avoid</strong> <span className="text-red-700">{labels(failed)}</span>
          </p>
        )}
        <p title={weak.join(", ")}>
          <strong>Weak topics</strong> {weak.length ? names(weak) : "none found yet"}
        </p>
      </div>

      <div className="shrink-0 p-3">
        <h3 className="mb-1 font-bold">Recent topics</h3>
        {recent.length === 0 ? (
          <p className="text-zinc-600">No topics yet. Ask a question and answer its quick check to see your level here.</p>
        ) : (
          <ul className="space-y-2">
            {recent.map((name) => {
              const { level, why } = topicLevel(twin, name);
              const text = level ?? "not assessed";
              return (
                <li key={name} title={why}>
                  <span className="mb-0.5 flex gap-2">
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="shrink-0 text-zinc-500">{text}</span>
                  </span>
                  <SegmentedBar filled={level ? LEVELS.indexOf(level) + 1 : 0} segments={LEVELS.length} color={level ? LEVEL_BAR[level] : undefined} label={`${name}: ${text}`} />
                </li>
              );
            })}
          </ul>
        )}
        <Link href="/twin?tab=topics" className="mt-3 inline-block font-bold underline underline-offset-2">
          See all {TOPIC_NAMES.length} topics →
        </Link>
      </div>
    </section>
  );
}
