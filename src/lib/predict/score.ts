// Exam question predictor: transparent topic scoring (deterministic, client-safe).
//
// score = 0.4·frequency + 0.2·recency + 0.3·lecture emphasis + 0.1·notes coverage   (user-approved weights)
//   frequency  share of past papers that asked the topic
//   recency    the same, but each paper weighted 0.5^(months before the latest paper / 6): recent papers count more
//   emphasis   how much it was taught: 0.5·chunks + 0.25·taught sessions (lectures + slide decks) + 0.25·cue phrases
//              ("important", "will come in the exam"…) in the transcripts and slides, each relative to the top topic
//   coverage   how much of the student's own notes (incl. figures) cover it, relative to the top topic
// Every score carries a plain-English reason built from the same numbers.

export const WEIGHTS = { frequency: 0.4, recency: 0.2, emphasis: 0.3, coverage: 0.1 } as const;
export type Signals = { [K in keyof typeof WEIGHTS]: number };

export const QTYPES = ["mcq", "short_answer", "conceptual", "numerical", "derivation", "design", "diagram", "code"] as const;
export type QType = (typeof QTYPES)[number];
export const QTYPE_LABEL: Record<QType, string> = {
  mcq: "MCQ",
  short_answer: "short answer",
  conceptual: "conceptual",
  numerical: "numerical",
  derivation: "derivation",
  design: "design / scenario",
  diagram: "diagram",
  code: "code",
};

export type ExamKind = "midsem" | "compre" | "quiz" | "other";

export interface ExamMeta {
  /** "compre-2026-06" */
  id: string;
  /** "Comprehensive, Jun 2026" */
  label: string;
  kind: ExamKind;
  date: string | null;
  semester: string | null;
  totalMarks: number | null;
  hasKey: boolean;
  /** "committed" = in the predictions JSON; "upload" = added by the student in the app. */
  origin: "committed" | "upload";
}

/** A past-paper question without its text (text stays in the local cache / the student's browser). */
export interface QuestionRef {
  exam: string;
  /** "Q2.c" */
  q: string;
  marks: number | null;
  type: QType;
  /** Course topic name, or null when no lecture topic covers it. */
  topic: string | null;
  /** Short subject name (always set): groups the "not in your lectures" list. */
  area: string;
}

export interface Emphasis {
  /** Transcript + slide chunks tagged with the topic. */
  chunks: number;
  /** Lectures / slide decks that teach it ("Lecture 3", "Week 2: Word Vectors 1 slides"). */
  sessions: string[];
  /** Cue-phrase hits ("important", "exam"…) and where. */
  cues: number;
  cueSessions: string[];
  /** Note chunks (incl. figure captions) tagged with it, and which notes. */
  notes: number;
  noteTitles: string[];
}

export interface TopicScore {
  name: string;
  score: number;
  signals: Signals;
  papers: number;
  ofPapers: number;
  marks: number;
  refs: QuestionRef[];
  reason: string;
}

export interface NotInLectures {
  area: string;
  papers: number;
  ofPapers: number;
  marks: number;
  refs: QuestionRef[];
  reason: string;
}

export interface PredictedQuestion {
  topic: string;
  text: string;
  type: QType;
  marks: number;
  modelAnswer: string;
  /** "AI model answer, grounded in Lecture 3: … (no official key)" */
  answerLabel: string;
  citations: { n: number; label: string; passage: string }[];
  /** Past question it imitates, e.g. "Comprehensive, Jun 2026 Q2.c". */
  styledOn: string | null;
}

export interface PredictionFile {
  builtAt: string | null;
  /** Build model that extracted and generated (GROQ_BUILD_MODEL). */
  model?: string | null;
  courseId: string;
  weights: typeof WEIGHTS;
  exams: ExamMeta[];
  refs: QuestionRef[];
  emphasis: Record<string, Emphasis>;
  topics: TopicScore[];
  notInLectures: NotInLectures[];
  questions: PredictedQuestion[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const KIND_LABEL: Record<ExamKind, string> = { midsem: "Mid-Sem", compre: "Comprehensive", quiz: "Quiz", other: "Exam" };

export function examLabel(kind: ExamKind, date: string | null, fallbackYear?: number | null): string {
  if (date) return `${KIND_LABEL[kind]}, ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
  return `${KIND_LABEL[kind]}${fallbackYear ? `, ${fallbackYear}` : ""}`;
}

/** "Comp Jun 2026" (compact, for chips). */
export function examShort(e: Pick<ExamMeta, "label">): string {
  return e.label.replace("Comprehensive", "Comp").replace(",", "");
}

const monthsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / (30.44 * 864e5);
const r2 = (x: number) => Math.round(x * 100) / 100;

function listText(xs: string[], max = 3): string {
  const ys = xs.slice(0, max);
  const more = xs.length - ys.length;
  const body = ys.length <= 1 ? ys.join("") : `${ys.slice(0, -1).join(", ")} and ${ys.at(-1)}`;
  return more > 0 ? `${ys.join(", ")} and ${more} more` : body;
}

export interface ScoreInput {
  exams: ExamMeta[];
  refs: QuestionRef[];
  emphasis: Record<string, Emphasis>;
  topicNames: string[];
  weights?: Signals;
}

/** Rank course topics (and the exam areas no lecture covers). Pure function of its inputs. */
export function scoreTopics({ exams, refs, emphasis, topicNames, weights = WEIGHTS }: ScoreInput): { topics: TopicScore[]; notInLectures: NotInLectures[] } {
  const examIds = new Set(exams.map((e) => e.id));
  const rs = refs.filter((r) => examIds.has(r.exam));
  const latest = exams.map((e) => e.date).filter((d): d is string => !!d).sort().at(-1) ?? null;
  const w = new Map(exams.map((e) => [e.id, e.date && latest ? 0.5 ** (Math.max(0, monthsBetween(e.date, latest)) / 6) : 0.5]));
  const wTotal = [...w.values()].reduce((a, x) => a + x, 0) || 1;
  const byId = new Map(exams.map((e) => [e.id, e]));
  const N = exams.length || 1;

  const maxOf = (f: (e: Emphasis) => number) => Math.max(0, ...topicNames.map((t) => (emphasis[t] ? f(emphasis[t]) : 0)));
  const mx = { chunks: maxOf((e) => e.chunks), sessions: maxOf((e) => e.sessions.length), cues: maxOf((e) => e.cues), notes: maxOf((e) => e.notes) };
  const rel = (x: number, m: number) => (m > 0 ? x / m : 0);

  const paperStats = (mine: QuestionRef[]) => {
    const inExams = [...new Set(mine.map((r) => r.exam))];
    const marks = mine.reduce((a, r) => a + (r.marks ?? 0), 0);
    const newest = inExams.map((id) => byId.get(id)!).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0];
    return { inExams, marks: Math.round(marks * 10) / 10, newest };
  };

  const topics: TopicScore[] = topicNames.map((name) => {
    const mine = rs.filter((r) => r.topic === name);
    const { inExams, marks, newest } = paperStats(mine);
    const em = emphasis[name] ?? { chunks: 0, sessions: [], cues: 0, cueSessions: [], notes: 0, noteTitles: [] };
    const cueW = mx.cues > 0 ? 0.25 : 0;
    const emph = (0.5 + (0.25 - cueW) / 2) * rel(em.chunks, mx.chunks) + (0.25 + (0.25 - cueW) / 2) * rel(em.sessions.length, mx.sessions) + cueW * rel(em.cues, mx.cues);
    const signals: Signals = {
      frequency: r2(inExams.length / N),
      recency: r2(inExams.reduce((a, id) => a + (w.get(id) ?? 0), 0) / wTotal),
      emphasis: r2(emph),
      coverage: r2(rel(em.notes, mx.notes)),
    };
    const score = r2(Object.entries(weights).reduce((a, [k, wt]) => a + wt * signals[k as keyof Signals], 0));

    const bits: string[] = [];
    if (inExams.length) {
      bits.push(`Appeared in ${inExams.length} of ${exams.length} past papers (${marks} marks${newest ? `, most recently ${newest.label}` : ""})`);
    } else bits.push(`Not asked in the ${exams.length} past papers yet`);
    if (em.sessions.length) bits.push(`taught in ${listText(em.sessions)}`);
    if (em.cues) bits.push(`stressed ${em.cues}× ("important" / "exam") in ${listText(em.cueSessions, 2)}`);
    if (em.notes) bits.push(`in ${em.noteTitles.length} of your notes`);
    return { name, score, signals, papers: inExams.length, ofPapers: exams.length, marks, refs: mine, reason: bits.join("; ") + "." };
  });
  topics.sort((a, b) => b.score - a.score || b.marks - a.marks || a.name.localeCompare(b.name));

  // Exam areas no lecture topic covers: grouped by the area name, ranked by frequency (then marks).
  const areas = new Map<string, QuestionRef[]>();
  for (const r of rs.filter((x) => !x.topic)) {
    const key = r.area.trim().toLowerCase();
    areas.set(key, [...(areas.get(key) ?? []), r]);
  }
  const notInLectures: NotInLectures[] = [...areas.values()]
    .map((mine) => {
      const { inExams, marks, newest } = paperStats(mine);
      return {
        area: mine[0]!.area,
        papers: inExams.length,
        ofPapers: exams.length,
        marks,
        refs: mine,
        reason: `Appeared in ${inExams.length} of ${exams.length} past papers (${marks} marks${newest ? `, most recently ${newest.label}` : ""}), but none of your lectures, slides or notes cover it.`,
      };
    })
    .sort((a, b) => b.papers - a.papers || b.marks - a.marks);
  return { topics, notInLectures };
}
