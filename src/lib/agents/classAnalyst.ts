// Class Material Analyst: reads the lecture transcript next to the student's own notes. It splits the subject into
// topics, repairs words the speech recognition got wrong, and reports what the notes lack compared to the lecture.

import { Command, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { z } from "zod";
import { cached, save } from "./cache";
import { addEvidence, evidenceBlock, fail, finish, Log, MAX_TOKENS, runningTask, skip, structured, type State } from "./state";
import { limits } from "./scope";
import { READ_CLASS, readClassMaterial } from "./tools";
import type { ClassReport, Conflict } from "./types";

const n = z.number().int();
const Report = z.object({
  topics: z.array(z.object({ title: z.string().describe("2-6 words"), summary: z.string().describe("1-2 sentences, from the passages only"), ids: z.array(n).describe("its best passages, at most 4") })).describe("3-5 topics, in teaching order"),
  corrections: z.array(z.object({ id: n, heard: z.string().describe("the wrong words exactly as in the transcript, 1-4 words"), meant: z.string() })).describe("technical terms the speech recognition got wrong; only when sure; [] if none"),
  gaps: z.array(z.object({ point: z.string().describe("one sentence"), id: n.describe("the lecture passage that has it") })).describe("up to 6 important points of the lecture that the notes lack"),
  note_claims: z.array(z.object({ id: n, claim: z.string() })).describe("up to 8 checkable facts in the NOTES (numbers, definitions, recommendations), copied closely"),
  contradictions: z.array(z.object({ topic: z.string(), notes_id: n, notes_claim: z.string(), lecture_id: n, lecture_claim: z.string() })).describe("statements of notes and lecture that can't both be true; different wording or detail is no contradiction; [] if none"),
});

/** What is kept for the next session on the same topic. */
interface Saved {
  report: ClassReport;
  conflicts: Omit<Conflict, "id" | "choice">[];
}

export async function classAnalyst(s: State, config: LangGraphRunnableConfig): Promise<Command> {
  const log = new Log(config);
  const task = runningTask(s);
  const base = { who: "class_analyst" as const, taskId: task.id };
  let started = Date.now();
  // One the student has already been asked about in this session isn't asked again.
  const contradictions = (conflicts: Saved["conflicts"]): Conflict[] => conflicts.filter((c) => !s.conflicts.some((x) => x.a === c.a)).map((c) => ({ ...c, id: crypto.randomUUID(), choice: null }));
  try {
    const hit = await cached<Saved>("class", task.brief, s.student, "", s.evidence, ({ report: r, conflicts }, n) => ({
      report: {
        topics: r.topics.map((t) => ({ ...t, evidence: t.evidence.map(n) })),
        corrections: r.corrections.map((c) => ({ ...c, n: n(c.n) })),
        gaps: r.gaps.map((g) => ({ ...g, n: n(g.n) })),
        noteClaims: r.noteClaims.map((c) => ({ ...c, n: n(c.n) })),
      },
      conflicts: conflicts.map((c) => ({ ...c, a: n(c.a), b: n(c.b) })),
    }));
    if (hit) {
      const { report, conflicts } = hit.report;
      log.step({ ...base, type: "decision", text: `This topic was analysed before and neither lecture nor notes have changed: reuses the saved report (${report.topics.length} topics, ${report.gaps.length} gaps, ${conflicts.length} contradictions, no AI call)`, args: { topics: report.topics.map((t) => t.title), gaps: report.gaps.map((g) => g.point) } });
      log.say({ kind: "class", report });
      return new Command({ goto: "planner", update: { ...finish(s, task, `${report.topics.length} topics, ${report.gaps.length} gaps in your notes (saved report)`), evidence: hit.evidence, classReport: report, conflicts: [...s.conflicts, ...contradictions(conflicts)], trace: log.trace, feed: log.feed } });
    }
    log.status("Class Analyst: reading the lecture and your notes…");
    log.step({ ...base, type: "tool_call", tool: READ_CLASS, args: { subject: task.brief }, text: `Calls ${READ_CLASS}` });
    const { evidence, numbers } = addEvidence(s.evidence, await readClassMaterial(task.brief, s.student));
    const read = evidence.filter((e) => numbers.includes(e.n));
    const lecture = read.filter((e) => e.origin === "lecture");
    const notes = read.filter((e) => e.origin === "notes");
    const files = [...new Set(read.map((e) => e.label.replace(/, p\. .*/, "")))];
    log.step({ who: "tool", taskId: task.id, type: "tool_result", tool: READ_CLASS, text: `${lecture.length} lecture and ${notes.length} notes passages from: ${files.join("; ") || "nothing"}`, ms: Date.now() - started });
    if (!read.length) return new Command({ goto: "planner", update: { ...skip(s, task, "Neither the lectures nor your notes cover this"), trace: log.trace } });

    started = Date.now();
    const res = await structured("class_analyst", {
      schema: Report,
      schemaName: "class_report",
      system: [
        "You are the Class Material Analyst of an AI tutor. You compare a lecture transcript with the student's own notes; other agents build a lesson on your report. Use only the passages, never your own knowledge, except to recognise a misheard technical term.",
        "The transcript was made by speech recognition: technical terms may be garbled into similar-sounding words. Report those as corrections.",
        "The notes were compiled by the student from explanations by a chatbot: they may lack things and may contain mistakes. Quote the notes' facts as they are, also when you think they are wrong.",
        ...(limits().short ? ["Keep the report short: 2 topics, at most 3 gaps and 5 facts. Start with the facts of the notes that were added in this session."] : []),
      ].join("\n"),
      user: [`Subject: ${task.brief}`, `LECTURE TRANSCRIPT: ${lecture.length ? lecture.map((e) => `[${e.n}]`).join(" ") : "none on this subject"}`, `STUDENT'S NOTES: ${notes.length ? notes.map((e) => `[${e.n}]`).join(" ") : "none on this subject"}`, evidenceBlock(read, 260)].join("\n\n"),
      onStatus: log.status,
      reasoningEffort: "low",
      maxTokens: MAX_TOKENS.classReport,
    });
    const r = res.data;
    const is = (group: typeof read, id: number) => group.some((e) => e.n === id);
    const flat = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
    const report: ClassReport = {
      topics: r.topics.map((t) => ({ title: t.title, summary: t.summary, evidence: t.ids.filter((x) => is(read, x)).slice(0, 4) })).filter((t) => t.evidence.length),
      // Only what is really in the transcript can be corrected.
      corrections: r.corrections.filter((c) => flat(c.heard) !== flat(c.meant) && flat(lecture.find((e) => e.n === c.id)?.text ?? "").includes(flat(c.heard))).map((c) => ({ n: c.id, heard: c.heard, meant: c.meant })),
      gaps: r.gaps.filter((g) => is(lecture, g.id)).map((g) => ({ point: g.point, n: g.id })),
      noteClaims: r.note_claims.filter((c) => is(notes, c.id)).map((c) => ({ claim: c.claim, n: c.id })),
    };
    const found = r.contradictions
      .filter((c) => is(notes, c.notes_id) && is(lecture, c.lecture_id))
      .map((c) => ({ topic: c.topic, a: c.notes_id, aClaim: c.notes_claim, b: c.lecture_id, bClaim: c.lecture_claim }));
    const conflicts = contradictions(found);
    // The agents after this one read the repaired words.
    const repaired = evidence.map((e) => report.corrections.filter((c) => c.n === e.n).reduce((x, c) => ({ ...x, text: x.text.replace(c.heard, `${c.heard} (misheard: ${c.meant})`) }), e));
    log.step({
      ...base,
      type: "decision",
      text: `${report.topics.length} topics; ${report.corrections.length} transcription errors repaired; ${report.gaps.length} gaps in the notes; ${conflicts.length} contradictions between notes and lecture`,
      args: { topics: report.topics.map((t) => t.title), corrections: report.corrections.map((c) => `${c.heard} → ${c.meant}`), gaps: report.gaps.map((g) => g.point), contradictions: conflicts.map((c) => `[${c.a}] ${c.aClaim} ↔ [${c.b}] ${c.bClaim}`) },
      model: res.model, tokens: res.tokens,
      ms: Date.now() - started,
    });
    const used = new Set([...report.topics.flatMap((t) => t.evidence), ...[...report.corrections, ...report.gaps, ...report.noteClaims].map((x) => x.n), ...found.flatMap((c) => [c.a, c.b])]);
    if (report.topics.length) await save<Saved>("class", task.brief, s.student, "", repaired.filter((e) => used.has(e.n)), { report, conflicts: found });
    log.say({ kind: "class", report });
    return new Command({
      goto: "planner",
      update: { ...finish(s, task, `${report.topics.length} topics, ${report.gaps.length} gaps in your notes`), evidence: repaired, classReport: report, conflicts: [...s.conflicts, ...conflicts], trace: log.trace, feed: log.feed },
    });
  } catch (err) {
    const error = log.failed(base, err);
    return new Command({ goto: "planner", update: { ...fail(s, task, error), trace: log.trace } });
  }
}
