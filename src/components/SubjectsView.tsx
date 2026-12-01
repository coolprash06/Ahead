"use client";

// Subjects: every course the student takes, each opening the same course page (chat, topic map,
// predicted questions, course material, twin levels). Shows what material each subject has and how
// the twin sees the student in it.

import Link from "next/link";
import { committedExamCount } from "@/lib/predict";
import { MATERIAL, materialStatus, notesCoverage } from "@/lib/rag/courses";
import { useAppState } from "@/lib/store";
import { effectiveLearning, STYLE_LABEL, subjectStrength, type Strength, type Twin } from "@/lib/twin";
import { Badge, Card, CourseChip, InventorySlot, Loading } from "./ui";

export const STRENGTH_TONE: Record<Strength, "red" | "amber" | "zinc" | "green"> = { weak: "red", "weak-to-intermediate": "amber", intermediate: "zinc", strong: "green" };
export const STATUS_BADGE = {
  full: { tone: "green", text: "Full material" },
  partial: { tone: "amber", text: "Partial material" },
  empty: { tone: "zinc", text: "No material yet" },
} as const;

/** "prefers formal definitions + step-by-step walkthroughs, short answers" (subject override or global default). */
export function styleLine(t: Twin, courseId: string): string {
  const L = effectiveLearning(t, courseId);
  const own = L.fromSubject.includes("styles") || L.fromSubject.includes("depth");
  return `${own ? "prefers" : "default:"} ${L.styles.map((x) => STYLE_LABEL[x]).join(" + ")}, ${L.depth} answers`;
}

export function SubjectsView() {
  const s = useAppState();
  if (!s) return <Loading />;
  const twin = s.twin;
  const subjects = Object.values(MATERIAL).map((m) => ({ m, course: s.courses.find((c) => c.id === m.courseId) })).filter((x) => x.course);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-pixel text-base text-gold [text-shadow:3px_3px_0_#000] sm:text-lg">Subjects</h1>
        <p className="text-sm text-zinc-600">Each subject has its own material, topic map, predicted questions and its own side of your twin. Nothing is shared between subjects.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {subjects.map(({ m, course }) => {
          const st = materialStatus(m, committedExamCount(m.courseId));
          const badge = STATUS_BADGE[st.level];
          const strength = twin ? subjectStrength(twin, m.courseId) : null;
          const notes = notesCoverage(m, "Your");
          return (
            <Link key={m.courseId} href={`/course/${m.courseId}`} className="group block">
              <Card className="h-full space-y-3 transition group-hover:-translate-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <CourseChip course={course!} />
                  <h2 className="font-semibold text-zinc-900">{course!.title}</h2>
                  <span className="ml-auto">
                    <Badge tone={badge.tone}>{badge.text}</Badge>
                  </span>
                </div>
                <p className="truncate text-sm text-zinc-600" title={`${st.line} ${notes.line}`}>
                  {st.line}
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <InventorySlot icon="book" value={m.meta.topics.length || course!.topics.length} label="topics" title={m.meta.topics.length ? "From your material" : "From the course handout"} />
                  <InventorySlot
                    icon="shield"
                    value={strength ? strength.level.replace("weak-to-intermediate", "weak+") : "–"}
                    sansValue
                    label="your level"
                    tone={strength ? ({ weak: "danger", "weak-to-intermediate": "warn", intermediate: "info", strong: "good" } as const)[strength.level] : "plain"}
                    title={twin && strength ? `${strength.why} · ${styleLine(twin, m.courseId)}` : undefined}
                  />
                  <InventorySlot icon="hourglass" value={st.hasPastPapers ? committedExamCount(m.courseId) : 0} label="past papers" />
                </div>
                <span className="btn btn-sm btn-gold">Open {course!.short ?? course!.title} →</span>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
