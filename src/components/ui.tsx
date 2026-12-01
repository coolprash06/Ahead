// Small shared presentational pieces.

"use client";

import { useState } from "react";
import type { Course } from "@/lib/types";

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`panel p-4 ${className}`}>{children}</section>;
}

export function CourseChip({ course }: { course: Course }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 border-2 border-black bg-white px-1.5 py-0.5 text-xs font-bold text-ink"
      title={`${course.code} ${course.title}`}
    >
      <span className="h-2.5 w-2.5 border border-black" style={{ backgroundColor: course.color }} />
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
    red: "bg-red-100 text-red-800",
    amber: "bg-amber-100 text-amber-900",
    zinc: "bg-zinc-100 text-zinc-700",
    green: "bg-emerald-100 text-emerald-800",
  }[tone];
  return (
    <span title={title} className={`inline-flex items-center border-2 border-black px-1.5 py-0.5 text-xs font-semibold ${cls}`}>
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
export function mergeChunks<T extends { id: string; assessmentId: string; title: string }>(ts: T[], hoursOf: (t: T) => number): { key: string; task: T; count: number; hours: number; part?: string }[] {
  const out = new Map<string, { key: string; task: T; count: number; hours: number; parts: number[]; of: number }>();
  for (const t0 of ts) {
    // "Implement X (1/2)" and "Implement X (2/2)" are halves of one step.
    const m = t0.title.match(/\s*\((\d+)\/(\d+)\)$/);
    const t = { ...t0, title: t0.title.replace(/\s*\(\d+\/\d+\)$/, "") };
    const k = `${t.assessmentId}|${t.title}`;
    const cur = out.get(k);
    if (cur) {
      cur.count++;
      cur.hours += hoursOf(t);
      if (m) cur.parts.push(Number(m[1]));
    } else out.set(k, { key: t.id, task: t, count: 1, hours: hoursOf(t), parts: m ? [Number(m[1])] : [], of: m ? Number(m[2]) : 0 });
  }
  // "1/2", or "1–2/3" when several chunks of one step land on the same day.
  return [...out.values()].map(({ parts, of, ...x }) => {
    const lo = Math.min(...parts);
    const hi = Math.max(...parts);
    return { ...x, part: parts.length ? `${lo === hi ? lo : `${lo}–${hi}`}/${of}` : undefined };
  });
}

/** "Assignment 2: CPU scheduler simulator" -> "A2 · CPU scheduler simulator"; "Comprehensive exam" -> "Compre". */
export function shortAssessment(name: string, headOnly = false): string {
  const [head0, ...rest] = name.split(":");
  const head = head0!
    .trim()
    .replace(/^assignment\s*(\d+)/i, "A$1")
    .replace(/^quiz\s*(\d+)/i, "Q$1")
    .replace(/^lab\s*(\d+)/i, "Lab $1")
    .replace(/^comprehensive( exam)?/i, "Compre")
    .replace(/^mid[- ]?sem(ester)?( exam)?/i, "Midsem");
  const tail = rest.join(":").trim().split(/\s+/).slice(0, 3).join(" ");
  return tail && !headOnly ? `${head} · ${tail}` : head;
}

export function Loading() {
  return <div className="animate-pulse text-sm text-zinc-400">Loading your plan…</div>;
}

// ---------------- voxel-brutalist kit ----------------

/** Panel: the brutalist card (alias of Card for new code). */
export const Panel = Card;

/** Original 8×8 pixel icons. k = outline, w = white, # / o = the icon's two colours. */
const ICONS = {
  clock: { rows: ["..kkkk..", ".kwwwwk.", "kwwkwwwk", "kwwkwwwk", "kwwkkkwk", "kwwwwwwk", ".kwwwwk.", "..kkkk.."], c: {} },
  hourglass: { rows: ["kkkkkkkk", ".k####k.", "..k##k..", "...kk...", "...kk...", "..kw#k..", ".kw###k.", "kkkkkkkk"], c: { "#": "#f2b705" } },
  book: { rows: [".kkkkkk.", "k######k", "k#oooo#k", "k######k", "k######k", "k######k", "kwwwwwwk", ".kkkkkk."], c: { "#": "#8b5a2b", o: "#f2b705" } },
  flame: { rows: ["...k....", "..k#k...", "..k##k..", ".k#oo#k.", ".k#oo#k.", "k##oo##k", "k#oooo#k", ".kkkkkk."], c: { "#": "#d7263d", o: "#f2b705" } },
  bulb: { rows: ["..kkkk..", ".k####k.", "k##ww##k", "k##w###k", ".k####k.", "..kook..", "..kook..", "...kk..."], c: { "#": "#f2b705", o: "#7d7d7d" } },
  check: { rows: [".......k", "......k#", ".....k#k", "k...k#k.", "#k.k#k..", "k#k#k...", ".k#k....", "..k....."], c: { "#": "#5da130" } },
  shield: { rows: ["kkkkkkkk", "k##ww##k", "k##ww##k", "k######k", "k######k", ".k####k.", "..k##k..", "...kk..."], c: { "#": "#4dd9e8" } },
} as const;
export type IconName = keyof typeof ICONS;

export function PixelIcon({ name, size = 20, className = "" }: { name: IconName; size?: number; className?: string }) {
  const icon = ICONS[name];
  const col = (ch: string) => (ch === "k" ? "#111" : ch === "w" ? "#fff" : ((icon.c as Record<string, string>)[ch] ?? "#111"));
  return (
    <svg viewBox="0 0 8 8" width={size} height={size} className={`px-icon ${className}`} aria-hidden>
      {icon.rows.flatMap((r, y) => [...r].map((ch, x) => (ch === "." ? null : <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={col(ch)} />)))}
    </svg>
  );
}

const SLOT_TONE = {
  plain: "bg-paper text-ink",
  danger: "bg-redstone text-white",
  warn: "bg-gold text-ink",
  good: "bg-grass text-ink",
  info: "bg-diamond text-ink",
  stone: "bg-stone text-white",
} as const;
export type SlotTone = keyof typeof SLOT_TONE;

/** Inventory slot: tile with an icon, a big pixel value and a tiny label. Clickable when onClick is set. */
export function InventorySlot({
  icon,
  value,
  label,
  tone = "plain",
  onClick,
  active,
  title,
  className = "",
  sansValue,
}: {
  icon?: IconName;
  value: React.ReactNode;
  /** Render the value in the sans font (for words rather than numbers). */
  sansValue?: boolean;
  label: React.ReactNode;
  tone?: SlotTone;
  onClick?: () => void;
  active?: boolean;
  title?: string;
  className?: string;
}) {
  const body = (
    <>
      <span className="flex items-start justify-between gap-1">
        {icon && <PixelIcon name={icon} size={20} />}
        {onClick && <span className="text-[10px] font-bold opacity-60">{active ? "▲" : "▼"}</span>}
      </span>
      <span className={`mt-1.5 block leading-tight tabular-nums ${sansValue ? "text-base font-bold" : "font-pixel text-sm"}`}>{value}</span>
      <span className="mt-1 block text-[12px] font-semibold uppercase leading-tight tracking-wide opacity-85">{label}</span>
    </>
  );
  const cls = `block min-w-0 border-[3px] border-black p-2 text-left ${SLOT_TONE[tone]} ${active ? "translate-x-[2px] translate-y-[2px] shadow-[1px_1px_0_#000]" : "shadow-[3px_3px_0_#000]"} ${className}`;
  return onClick ? (
    <button type="button" onClick={onClick} title={title} aria-expanded={active} className={`${cls} transition-transform active:translate-x-[3px] active:translate-y-[3px] active:shadow-none`}>
      {body}
    </button>
  ) : (
    <div title={title} className={cls}>
      {body}
    </div>
  );
}

/** Blocky XP-style bar: `filled` of `segments` blocks lit. */
export function SegmentedBar({ filled, segments = 10, color = "#5da130", label }: { filled: number; segments?: number; color?: string; label?: string }) {
  return (
    <div className="flex gap-[3px]" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={segments} aria-valuenow={filled}>
      {Array.from({ length: segments }, (_, i) => (
        <span key={i} className="h-3.5 flex-1 border-2 border-black" style={{ backgroundColor: i < filled ? color : "#d9d3c5" }} />
      ))}
    </div>
  );
}

const CHIP_TONE = {
  plain: "bg-white",
  red: "bg-red-100 text-red-900",
  amber: "bg-amber-100 text-amber-900",
  green: "bg-emerald-100 text-emerald-900",
  cyan: "bg-cyan-100 text-cyan-900",
  dark: "bg-ink text-paper",
} as const;
export type ChipTone = keyof typeof CHIP_TONE;
export function Chip({ children, tone = "plain", title, className = "" }: { children: React.ReactNode; tone?: ChipTone; title?: string; className?: string }) {
  return (
    <span title={title} className={`inline-flex max-w-full items-center gap-1 truncate border-2 border-black px-1.5 py-0.5 text-xs font-semibold ${CHIP_TONE[tone]} ${className}`}>
      {children}
    </span>
  );
}

/** Tabs: one panel visible at a time. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; icon?: IconName; count?: number }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="flex flex-wrap gap-2">
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <button key={t.id} role="tab" type="button" aria-selected={on} onClick={() => onChange(t.id)} className={`btn btn-sm ${on ? "btn-gold" : ""}`}>
            {t.icon && <PixelIcon name={t.icon} size={14} />}
            {t.label}
            {t.count != null && t.count > 0 && <span className="border-2 border-black bg-white px-1 text-[11px] leading-none">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Click-to-expand: a one-line headline, details on demand. */
export function Expand({ label, openLabel, children, defaultOpen = false, className = "" }: { label: string; openLabel?: string; children: React.ReactNode; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="btn btn-sm">
        {open ? "▲" : "▼"} {open ? (openLabel ?? label) : label}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

/** Pixel-font page title (gold, on the stone) with an optional one-line subtitle. */
export function PageTitle({ children, sub, right }: { children: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
      <div className="min-w-0">
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">{children}</h1>
        {sub && <p className="mt-1 text-sm text-zinc-500">{sub}</p>}
      </div>
      {right && <div className="ml-auto">{right}</div>}
    </div>
  );
}

/** Pixel-font section title inside a panel. */
export function SectionTitle({ children, icon, right }: { children: React.ReactNode; icon?: IconName; right?: React.ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {icon && <PixelIcon name={icon} size={16} />}
      <h2 className="font-pixel text-xs">{children}</h2>
      {right && <div className="ml-auto text-xs text-zinc-500">{right}</div>}
    </div>
  );
}
