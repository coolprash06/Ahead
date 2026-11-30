"use client";

// Subjects: every course the student takes, each opening the same course page (chat, topic map,
// predicted questions, course material, twin levels). Shows what material each subject has and how
// the twin sees the student in it.

import Link from "next/link";
import { committedExamCount } from "@/lib/predict";
import { MATERIAL, materialStatus, notesCoverage } from "@/lib/rag/courses";
import { useAppState } from "@/lib/store";
import { effectiveLearning, STYLE_LABEL, subjectStrength, type Strength, type Twin } from "@/lib/twin";
import { Badge, Card, CourseChip, Loading } from "./ui";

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
        <h1 className="text-2xl font-semibold tracking-tight">Subjects</h1>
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
              <Card className="h-full space-y-3 transition group-hover:border-zinc-400">
                <div className="flex flex-wrap items-center gap-2">
                  <CourseChip course={course!} />
                  <h2 className="font-semibold text-zinc-900">{course!.title}</h2>
                  <span className="ml-auto">
                    <Badge tone={badge.tone}>{badge.text}</Badge>
                  </span>
                </div>
                <p className="text-sm text-zinc-600">{st.line}</p>
                <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1 text-xs">
                  <dt className="text-zinc-400">Topics</dt>
                  <dd className="text-zinc-700">{m.meta.topics.length ? `${m.meta.topics.length} from your material` : `${course!.topics.length} from the course handout`}</dd>
                  {twin && strength && (
                    <>
                      <dt className="text-zinc-400">Your twin here</dt>
                      <dd className="flex flex-wrap items-center gap-1.5 text-zinc-700">
                        <span title={strength.why}>
                          <Badge tone={STRENGTH_TONE[strength.level]}>{strength.level}</Badge>
                        </span>
                        <span>{styleLine(twin, m.courseId)}</span>
                      </dd>
                    </>
                  )}
                  <dt className="text-zinc-400">Notes</dt>
                  <dd className="text-zinc-700">{notes.line}</dd>
                  <dt className="text-zinc-400">Past papers</dt>
                  <dd className="text-zinc-700">{st.hasPastPapers ? `${committedExamCount(m.courseId)} exams analysed` : "none analysed yet"}</dd>
                </dl>
                <span className="inline-block text-xs font-medium text-indigo-700 group-hover:underline">Open {course!.short ?? course!.title} →</span>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
