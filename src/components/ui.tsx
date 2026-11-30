// Small shared presentational pieces.

import type { Course } from "@/lib/types";

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-xl border border-zinc-200 bg-white p-5 shadow-sm ${className}`}>{children}</section>;
}

export function CourseChip({ course }: { course: Course }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ backgroundColor: `${course.color}1a`, color: course.color }}
      title={`${course.code} ${course.title}`}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: course.color }} />
      {shortName(course)}
    </span>
  );
}

/** "OS", "PPL", "TOC": initials of the significant words in the title. */
export function shortName(course: Course): string {
  if (course.short) return course.short;
  const skip = new Set(["of", "and", "the", "in", "to", "for"]);
  return course.title
    .split(/\s+/)
    .filter((w) => w && !skip.has(w.toLowerCase()))
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export function Badge({ tone, children, title }: { tone: "red" | "amber" | "zinc" | "green"; children: React.ReactNode; title?: string }) {
  const cls = {
    red: "bg-red-50 text-red-700 ring-red-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    zinc: "bg-zinc-100 text-zinc-600 ring-zinc-200",
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  }[tone];
  return (
    <span title={title} className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${cls}`}>
      {children}
    </span>
  );
}

export function hours(h: number): string {
  const r = Math.round(h * 2) / 2; // nearest half hour
  if (r < 1) return `${Math.max(15, Math.round(h * 60 / 15) * 15)} min`;
  return `${r % 1 === 0 ? r.toFixed(0) : r.toFixed(1)}h`;
}

/** "1.4×": the personal factor, formatted the same everywhere. */
export function factorText(f: number): string {
  return `${f.toFixed(1)}×`;
}

/**
 * Chunks of the same task on the same day (e.g. two 1.5h halves of one build
 * step) shown as one row with combined hours, so they don't look like duplicates.
 */
export function mergeChunks<T extends { id: string; assessmentId: string; title: string }>(ts: T[], hoursOf: (t: T) => number): { key: string; task: T; count: number; hours: number }[] {
  const out = new Map<string, { key: string; task: T; count: number; hours: number }>();
  for (const t0 of ts) {
    // "Implement X (1/2)" and "Implement X (2/2)" are halves of one step.
    const t = { ...t0, title: t0.title.replace(/\s*\(\d+\/\d+\)$/, "") };
    const k = `${t.assessmentId}|${t.title}`;
    const cur = out.get(k);
    if (cur) {
      cur.count++;
      cur.hours += hoursOf(t);
    } else out.set(k, { key: t.id, task: t, count: 1, hours: hoursOf(t) });
  }
  return [...out.values()];
}

export function Loading() {
  return <div className="animate-pulse text-sm text-zinc-400">Loading your plan…</div>;
}
