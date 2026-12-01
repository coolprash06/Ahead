# HANDOFF: Ahead (team Riverdale, hah26 EdTech)

Deadline: **Dec 1, 2026, 08:00 Dubai**. Hard stop for coding ~05:00, then README + pitch until 07:30.
Repo: github.com/coolprash06/hah26-riverdale. Read `prd.md` for the hackathon rules (the product has since pivoted, see below).

**Working rules (from the user):**
- **Never run git** (not even read-only). The user commits and pushes. Say when a step is done so they can commit.
- Never print or commit secrets. `.env.local` holds `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `QDRANT_URL`, `QDRANT_API_KEY`.
- Don't make product decisions alone: ask on judgement calls.
- **Don't run `npm run ingest` or `npm run predict`**: the user runs them in their own terminal and pastes the output.
- **Don't start a dev server**: the user's runs on :3000. Say if it needs a restart.
- Groq free tier ≈ 8k tokens/min per model: keep prompts lean.
- Next.js 16.4 has breaking changes: check `node_modules/next/dist/docs/` before unfamiliar APIs (see `AGENTS.md`).

## Status (Dec 1 ~04:40 Dubai, after the multi-subject session)
Done: planner, Today/Plan, risk engine, crunch forecast, AI task steps, handout upload + extraction eval (42/42), AI Twin core,
step 1 (RAG doubt chat + Curator + topic map), off-topic handling, step 2 (onboarding + Your Twin), rate-limit rework + demo cache,
step 3 (twin-tuned roadmap), **multi-source ingest (slides / notes / papers / figure captions)**, **transcript titles**, **step 4 exam
predictor (code complete, not yet run)**, **multi-subject structure + per-subject twin** (below). `tsc` + `eslint` pass; `npm run build`
NOT re-run (it would clobber the user's running dev server's `.next`). Store key **`hah26-state-v6`**. Practice mode is cut (user decision).

### NEXT SESSION: pending, in this order
1. **Token audit (code, no LLM calls).** Estimate Groq tokens per remaining job: LLM re-ingest (topic + assign + merge calls), predict
   (extraction + generation), demo cache (4 chat turns), one live chat turn, one Curator run. Then cut them: topic extraction from
   samples/summaries instead of full chunk outlines, papers = abstracts only in the topic step (already true; verify), lean chat retrieval
   (fewer/shorter excerpts, shorter history), and every build step cached (topics/merge already are; check predict + demo cache). Report
   before/after numbers.
2. **Google Gemini as a second provider for BUILD-time jobs** (ingest topics, predict, demo cache). Live chatbot stays on Groq gpt-oss-120b,
   Curator + Your Twin summary on Groq 20b. Cross-provider fallback, always labelled (UI + README + committed outputs record the model).
   Needs a `GEMINI_API_KEY` in `.env.local` (user adds it; never print it) + `.env.example` line.
3. **Then the LLM jobs** (see "Quota situation" below for exact commands): re-ingest -> predict -> `predict-eval` + spot-check -> demo cache.
   **No Groq 120b use tonight**: its quota is recovering for the 13:00 demo, so these run on Gemini (or another non-120b build model).
- Still open from the multi-subject work: OS material (user adds it, then `npm run ingest -- os` / `npm run predict -- os`); notes coverage
  shows real numbers only after the LLM re-ingest; `npm run build` check; README (subjects, isolation check, per-subject twin, demo seed
  decisions, which model built what).

### Voxel twin UI + stone theme (Dec 1 ~04:30, no LLM calls)
- `/twin` hero: `components/twin3d/` (`studentModel.ts` = original voxel student + pedestal + room, no three import;
  `TwinScene.tsx` = r3f scene, idle turn + drag; `TwinStage.tsx` = `next/dynamic` ssr:false + WebGL check + static SVG front view).
  Beside it the character sheet (`CharacterSheet` in TwinView: summary, subject stat bars, traits as perks with edits, topic badges).
- Design system "voxel-brutalist" (user-directed): `globals.css` tokens (grass/dirt/stone/bedrock/gold/diamond/redstone/paper/ink),
  `.panel`, `.btn` (+ `btn-go/gold/danger/sm/lg`, press-down), square corners app-wide, text-sm=15px/text-xs=14px, `main` remaps zinc
  400-700 to light only on the stone. `ui.tsx` kit: Panel, PixelIcon (original 8×8 icons), InventorySlot, SegmentedBar, Chip, Tabs,
  Expand, PageTitle, SectionTitle. Pixel font for titles + big numbers only, never sentences.
  Today = HUD slots + task tiles + risk tiles (why/recovery on click, crunch + fix-all merged strip). Twin = hero (3D + summary +
  subject bars) then Tabs. Predicted questions + topic map = tiles with expand. Deps added: three, @react-three/fiber,
  @react-three/postprocessing, postprocessing, @types/three. Never call the style "Minecraft" anywhere.

### Multi-subject + per-subject twin (Dec 1 ~04:30, no LLM calls used)
- **Subjects:** `MATERIAL` in `rag/courses.ts` = llm (`intro-to-llms/`), os (`os/`), ppl (`popl/`), toc (`toc/`), each with its own
  folder (`transcripts/ slides/ tutorials/ notes/ papers/ past-papers/`, `.gitkeep`, contents gitignored), Qdrant collection
  (`ahead-<dir>`), `generated/<dir>.json` + `predictions-<dir>.json` (empty placeholders for os/popl/toc). CLI takes id or folder:
  `npm run ingest -- os`, `npm run predict -- popl`. Predict reads `data/courses/<dir>/past-papers/`, falls back to `data/past-papers/<dir>/`.
  Ingest/caption/topic prompts use `MATERIAL[id].title` (byte-identical for LLM, so the resume cache still hits).
- **Tutorials:** `tutorials/*.pdf`, chunked like slides, kind `tutorial`, cited "<title> tutorial, p. X", unit code `U` in the merge; count as taught material in the predictor.
- **Isolation:** every point has payload `course` (keyword index). `hybridSearch(col, courseId, …)` / `scrollAll(col, courseId, …)` always
  filter on it, never retry unfiltered, and drop non-matching payloads in code (`onlyCourse`). `scripts/tag-course.mts` backfilled the live
  LLM collection (152/152 tagged, kind/paper index added). Check: `npx tsx eval/isolation-check.mts` (offline, 20 checks) and
  `--live` (+ Qdrant: cross-subject filter returns 0 hits): 24/24 passed. Curator + past-paper routes use the server's topic map for the subject.
- **UI:** nav "Subjects" (`/subjects`, `SubjectsView.tsx`); `/course/[id]` for all 4. `materialStatus()` -> full/partial/empty badge +
  "Answers come from 4 lecture transcripts only" + missing folders; empty -> `EmptyMaterial` (folders + commands), topic map falls back to
  handout topics (user decision), predictor explains it needs ingest first. Seed/planner keep the handout topics for OS/PPL/TOC (assessment topic ranges index them).
- **Twin:** `TwinCourse.profile: SubjectProfile` (strength, styles, depth, mathComfort, phrasing, recurringConfusions, approaches, approachPins).
  `subjectStrength()` (set > grades: <50 weak, <65 weak-to-intermediate, <80 intermediate, else strong), `effectiveLearning()` (subject, then
  global), `approachSummary(t, courseId)` (subject verdicts + only GLOBAL PINS as fallback, never other subjects' chat counts).
  `doubtSlice` / `getTwinContext(purpose, courseId)` subject-first; chat prompt gets a strength line. `recordCheck`/`logDoubt` write the subject
  (global approach counts = all-subject total). Curator `recurring_confusion` / `approach_*` / `doubt_phrasing` -> subject profile only.
  Notes quality MEASURED: `notesCoverage()` = taught topics whose `sources` include an `N-` note (needs the re-ingested map; old map says "re-ingest").
  Your Twin: "Your twin, per subject" cards (editable strength/styles/length/maths, approach pins), timeline shows the subject.
- **Demo (user decisions):** OS strong (student's word) + formal/short, keeps the 14/30 midsem + weak Sync/Deadlocks; LLM weak-to-intermediate +
  analogies, maths 2; PPL/TOC blank profile, strength from grades, keep their weak/strong topics. Global defaults: example + step-by-step, short,
  maths 3. One OS Curator history entry added. **Store key `hah26-state-v6`.**
- Offline twin check: `npx tsx eval/out/twin-subjects-check.mts` (9/9, gitignored). Headless browser pass (API blocked): no runtime errors.
- After a re-ingest every point is tagged automatically (no need to re-run `tag-course`). Opening Your Twin after the v6 re-seed auto-requests
  a new summary (Groq 20b).

### ⚠ Quota situation + pending LLM steps (BLOCKED: do items 1-2 above first; no 120b tonight)
- gpt-oss-120b **daily limit is used up** (199,709/200,000 TPD): the full re-ingest crashed on it **before the Qdrant upsert**.
  **The live index is still the OLD transcripts-only one** (152 chunks, 15 topics); `intro-to-llms.json` is the old map (+ new titles).
- Figure captions finished and are cached (`data/courses/intro-to-llms/.cache/captions.json`, 21 figures). Per-source topic results
  from the crashed run were NOT cached (resumable caching was added after it), so the re-ingest redoes all topic calls (~40k tokens).
- **No Groq calls at all** until the user picks the build model: gpt-oss-120b (after the daily reset) or `qwen/qwen3.8-27b`.
  Set it per job with **`GROQ_BUILD_MODEL`** (falls back to `GROQ_MODEL`, then 120b). The product model is unchanged.
- Pending, in order (all use the build model):
  1. Re-ingest (user runs it): `GROQ_BUILD_MODEL=<model> npm run ingest -- llm`. Resumable: just re-run after a crash. Paste the output,
     esp. any `NOTE: these previous topic names are gone` (the demo twin's weak topics are keyed by name: Quantization…, Evaluation…).
  2. `npm run titles` is NOT needed after a re-ingest (the titles are in the transcript headers now); it is for title-only changes.
  3. Predict (user runs it): `GROQ_BUILD_MODEL=<model> npm run predict` (~4 extraction + 5 generation calls, ~40k tokens).
  4. Claude: `npx tsx eval/predict-eval.mts` (no LLM) + **spot-check the question→topic mapping** in
     `data/past-papers/intro-to-llms/.cache/extracted.json` (the eval notes already say "spot-checked": make that true or edit it).
  5. Claude: demo cache: `LLM_NO_FALLBACK=1 GROQ_BUILD_MODEL=<model> npx tsx --env-file=.env.local eval/gen-demo-cache.mts
     "What is quantization?" "How do embeddings capture meaning?" "How is RAG different from just asking the LLM?" "What is function calling in LLM agents?"`
     Only after the re-ingest (cached answers cite chunk numbers from retrieval). If the model isn't 120b, say so in the README.
- **Untested:** the qwen path in `extractJson` (non-gpt-oss models get JSON mode + the schema in the prompt + `<think>` stripping +
  zod validation). No call was allowed to test it. If qwen is chosen, watch the first call's output before letting a long run continue.

## Build order (user-approved)
1. ~~RAG course chatbot + adaptive explanations + Twin Curator~~ **done**.
2. ~~Onboarding + Your Twin page~~ **done** (see "Steps 2-3").
3. ~~Twin feeds the roadmap~~ **done** (see "Steps 2-3").
4. ~~Exam predictor~~ **code done, run pending** (see "Step 4"). Practice mode (stretch) cut.
5. **Proof before progress.** Submission tasks need a screenshot; vision model checks it; deterministic timestamp-vs-deadline compare.
   "Mark without proof" allowed, counted in `twin.proof.withoutProof`.
6. Stretch, only if everything else is done before 04:30: raise risk for topics with weak prerequisites.

**Model routing (user rule):** every product feature uses gpt-oss-120b; never downgrade silently. gpt-oss-20b only for the Curator and
the Your Twin summary (small jobs) and as the labelled backup once the daily quota is gone. `qwen/qwen3.8-27b` (id verified) for image
captions at ingest; possibly the build model for tonight's one-time jobs (`GROQ_BUILD_MODEL`, user decides).
**Protect the 120b daily quota (200k tokens/day):** Claude's dev tests use 20b or cached results; 120b only for one-time generation runs,
final checks and the live demo.

## Multi-source ingest + titles (this session)
- **Material** (`src/lib/rag/material.ts`), all under `data/courses/intro-to-llms/` (slides/, papers/, notes/ gitignored):
  - `transcripts/lecture-NN.txt`: header `Lecture: N / Title: … / ---` (added this session; Claude chose the titles from content:
    L1 RAG Pipelines and Retrieval Techniques, L2 LLM Agents and Tool Use, L3 Fine-Tuning, Memory and Quantization, L4 Vector Databases
    and Graph RAG; no dates known). Cited "Lecture N: Title".
  - `slides/*.pdf` (any name; 6 decks): one chunk per page (short pages merged). Title from file name (`week01-llm-introduction` ->
    "Week 1: LLM Introduction"). Cited "<title> slides, p. X". Full course material (weight 1).
  - `notes/*.md` (8 Obsidian notes): frontmatter, `[[link|alias]]`, highlights, callouts, comments stripped; `#` headings = sections.
    Cited "Notes: <note title>". `![[Pasted image ….png]]` embeds -> figure chunks (21 of 28 PNGs are embedded; orphans skipped).
  - `papers/*.pdf` (5; two renamed by the user to `a-survey-on-prompt-engineering.pdf` / `a-survey-to-improve-prompt-engineering.pdf`):
    the ABSTRACT is one chunk at weight 0.3; the body is indexed (weight 0.5, stops at References) but only searched for papers the
    student ticks "Discussed in detail in class" (Course material panel on /course/llm; `twin.detailedPapers`, `setPaperDetailed()`;
    sent as `detailedPapers` to `/api/chat`). Cited "Paper: <title> (abstract)" / "Paper: <title>, p. X".
- **Figures:** captioned once by qwen (`describeImage()` in `llm.ts`, `GROQ_VISION_MODEL`), cached by file hash, indexed as caption +
  ~60 words of note text around it. Payload carries `image` (file name); `Citation.image` is passed to the client. **Not built yet:**
  showing the image in chat (needs an image route reading `notes/`; images are local-only/gitignored: for the deployed demo either
  ship only the demo-cache images or say "images are local-only").
- **Topics:** one call per source (each transcript, slide deck, note; all paper abstracts together), then merge by id (code keeps every
  item), told to reuse the current 15 topic names when it is the same topic. Paper bodies inherit their abstract's topics and never count
  toward `chunkCount`. Topic map gained `sources[]` (per topic) and `meta.sources[]`. **Resumable:** every topic/merge call is cached by
  model+prompt in `data/courses/<dir>/.cache/topics.json`; the daily-quota error stops the run immediately. Flags: `--dry-run` (no AI,
  no Qdrant: prints sources, chunks, citations, abstracts), `--no-images`, `--no-topics`.
- **Qdrant:** payload indexes on `kind` + `paper` (Qdrant Cloud refuses unindexed filters). `hybridSearch()` hides paper bodies unless
  detailed and multiplies scores by payload `weight`; on an old collection without the index it retries unfiltered (verified). The
  filter was verified on a throwaway collection (deleted). `scrollAll()`, `setPayload()` added.
- **`npm run titles`** (`scripts/update-titles.mts`): pushes transcript header titles into Qdrant `title`/`cite` + the topic map; no
  re-embedding, no LLM. Run this session: 152/152 points updated; chat citations now read "Lecture 3: Fine-Tuning, Memory and Quantization".
- **Seed hours (user-approved):** one LLM "lecture" = one taught session (transcript or slide deck, ~10 sessions), so slides/notes
  don't triple LLM revision hours (`llmTopics()` in `seed.ts`).

## Step 4: exam predictor (this session; code complete, not yet run on real data)
- **Papers:** `data/past-papers/intro-to-llms/2024.pdf` + `2126.pdf` (gitignored), each holding TWO exams. Read from the content:
  Mid-Sem Oct 2025 (30M) and Comprehensive Dec 2025 (40M) = Sem 1 2025-26; Mid-Sem May 2026 (25M) and Comprehensive Jun 2026 (70M) = Sem 2.
  **No answer keys.** Some question text is missing (images): 2126 Mid-Sem Q1/Q2, the 2024 Mid-Sem Q5 hint, the LoRA matrix size.
- **`npm run predict`** (`scripts/predict.mts`; `--dry-run`, `--no-generate`, `--regen`):
  1. `src/lib/predict/extract.ts`: split each PDF into exams at exam headers; kind/semester/date/marks from the header; key = a narrow
     text hint or a `<name>-key.pdf` companion. One build-model call per exam: number, stem (≤50 words, no MCQ options), marks, type
     (mcq/short_answer/conceptual/numerical/derivation/design/diagram/code), topic (exact name or unmatched), area, key answer.
     Cached in `data/past-papers/intro-to-llms/.cache/extracted.json` (gitignored; keyed by text + topic list + model).
  2. Emphasis from Qdrant payloads (`scrollAll`): taught chunks (transcripts + slides), sessions, cue phrases ("important", "exam"…),
     notes + figure chunks.
  3. `src/lib/predict/score.ts` (pure, client-safe): **score = 0.4 frequency + 0.2 recency + 0.3 lecture emphasis + 0.1 notes
     coverage** (user-approved, incl. the emphasis split). Recency: each paper weighted 0.5^(months before the latest paper / 6).
     Emphasis = 0.5 chunks + 0.25 sessions + 0.25 cues, each relative to the top topic. Every topic gets a reason ("Appeared in 3 of 4
     past papers (14 marks, most recently Comprehensive, Jun 2026); taught in Lecture 3 and …; stressed 2× …; in 2 of your notes.").
     Unmatched questions -> "Also examined, not in your lectures", grouped by area, ranked by frequency, no generated questions.
  4. Top 5 topics: 2 questions each (one short 0.5-3M, one longer 4-8M) in the professor's style (past questions on the topic + one
     sample per type), grounded in 4 retrieved excerpts, model answer labelled **"AI model answer, grounded in [citation] (no official
     key)"** (user wording). Cached in `.cache/generated.json`.
  5. Writes `src/lib/rag/generated/predictions-intro-to-llms.json` (committed; currently an empty placeholder): exams, question
     REFERENCES only (exam + number + marks + type + topic + area; **no past-paper text**, user rule), emphasis, scores, reasons,
     generated questions, model.
- **Client:** `src/lib/predict/index.ts` `coursePrediction()` = committed JSON + `state.pastPapers` uploads, re-scored in the browser;
  `predictionFactor()` 0.6–1.4× (user-approved). `PastPaper` type replaced (exam meta + question refs with text, browser only).
- **Upload:** `/api/past-paper` (PDF ≤4 MB, ≤3 exams, product model, one call per exam) -> stored in `state.pastPapers`; the store
  replans when `pastPapers` changes. Exams already in the committed set (same kind + month) are skipped.
- **UI:** `components/PredictorPanel.tsx` at the bottom of /course/llm: score formula line, "Revise first" banner, ranked topics with
  score bar, reason, past-question chips ("Comp Jun 2026 Q2.c · 6M"), weak flag **"Likely to come, and you're weak here: revise first"
  (beginner AND score ≥ 0.3, user-approved)**, predicted questions with "Show model answer" + citations, not-in-lectures list, uploads
  with remove. Not yet seen in a browser with real data.
- **Roadmap:** `topicWeightFn` × `predictionFactor` (likely topics get more time and sort first); Plan page line "LLM: likely exam
  topics first … X: likely to come, and you're weak here, so revise first."
- **Eval:** `eval/predict-eval.mts` (no LLM; reads the committed JSON; optional path arg for test data, which is then not saved): 4
  leave-one-out folds + time-ordered (predict the Jun 2026 Comprehensive from the 3 earlier), top-k topic hit rate (k = # lecture topics
  the held-out paper asked) vs frequency-only, material-only and random (expected values, ties split evenly), + marks covered. Writes
  `eval/results/predict-eval.md` for the README. Verified on synthetic data only.

## Steps 2-3 + rate limits (previous session)
### Rate limits (`src/lib/llm.ts`)
- **Per-minute 429** (short retry-after): the server streams a status line every second, "High demand — retrying in 23s…" (wait from the
  `retry-after` header or the "try again in 9m31s / 640ms" text, capped at 45s), then retries **120b**, up to 2 times. Then: demo/last-good
  cache if any, else a clear 503 "try again in a minute". No switch to 20b.
- **Daily quota** ("per day"/TPD/RPD in the message, or retry-after > 90s): status "Today's AI quota is used up." -> `demoData` (saved demo
  answer, source `demo`) -> in-memory last-good result -> 20b, source `fallback`, labelled "backup model" in the UI.
- **Demo cache:** `src/lib/rag/generated/demo-cache.json` (committed, starts `{}`), keyed `courseId:normalised question`, holds the raw
  120b `tutor_answer`. `ai/chat.ts` passes it as `demoData` only for fresh questions (no pending check, not a follow-up); citations are
  rebuilt from the same retrieval. Generate it (the script refuses to save non-120b output):
  `LLM_NO_FALLBACK=1 npx tsx --env-file=.env.local eval/gen-demo-cache.mts "What is quantization?" "..."`. Ask them verbatim on stage.
### Doubt chat additions
- `scope` per answer: `lecture` | `related` (general knowledge: amber "Not from your lectures — general knowledge" banner, no citations,
  logged as unmatched, never counted toward a topic or check) | `unrelated` (one-line decline + a suggested lecture question, nothing logged).
  Follow-ups inherit the session's scope. Topic picking prefers the most specific topic (quantization fix verified on 20b).
### Seed (task 1)
- LLM topics come from the topic map (`llmTopics()` in `seed.ts`); "lectures" = chunkCount / average chunks per lecture. Demo twin: weak
  Quantization + Evaluation (beginner), strong Embeddings (advanced), the rest intermediate from the 80% quiz. Quiz 2 = topics 8-14, Compre = all.
### Step 2: Your Twin (`/twin`, `components/TwinView.tsx`)
- Profile card: one-sentence AI summary (`/api/twin-summary`, 20b, `summaryContext()`; cached in `twin.summary`, auto on first view,
  "refresh" when the twin changed; `fallbackSummary()` otherwise), chips, counts per source.
- Traits (work / goals / learn): value, reason (`reasonFor`: usage evidence, `twin.reasons` quotes, or source text) and source tag
  (`sourceTag()`: set by you / you told us / inferred / inferred from chat / learned from usage / default). Every field editable.
- Courses: grades editor, target, confidence, weak/strong chips, topic levels with reason + tag + level override/reset (`LevelEstimate.tag`).
- What works for you: per-approach counts, "Works for me / Doesn't" pins (`twin.approachPins`, these beat chat counts).
- "What Ahead has learned" timeline: `twin.history` (accept/reject recorded in `applyProposal` / `rejectProposal`); demo has 5 simulated entries.
- Edits: `editTrait/editCourse/editTopicLevel/editApproach/editPhrasing/editRecurring` set source `you` + `twin.edited[path]`.
  Guards: learner skips `you`; `logDoubt` keeps an edited phrasing/recurring list; Curator is blocked on edited lists/pins.
- Onboarding = "Update your twin" panel: a Grades & CGPA tab, and "Describe your situation" -> `/api/onboard` (`ai/onboard.ts`, 120b) ->
  fields with verbatim quotes (non-verbatim quotes blanked, unknown topics dropped) -> reviewable diff with checkboxes; edited fields locked;
  applied ones get source `inferred` + reason "You wrote: ...".
### Step 3: twin-tuned roadmap (`src/lib/tune.ts`; card "Tuned to your twin" on Plan, one line + reason per adjustment)
- `planDeadline()`: submissions ordered as if due `internalBufferDays()` earlier (demo: 4 days). Risk still uses the real deadline.
- `retune()` (runs at the start of `replan()`) rebuilds revision for upcoming exams **only if untouched** (no task done, pushed or
  missed): topic weight = lectures x level (beginner 1.5, intermediate 1, advanced 0.7); target grade A x1.2 / A- x1.1 hours; chunk size =
  session length / personal factor (0.5-1.5h).
- Today puts the hardest task first when a preferred study time is known. `store.update()` replans whenever the twin object changes; the
  seed learns the twin before planning.
### UI fixes (task 4)
- Exam risk headline/reason: "At this pace you'll have covered ~X% of revision by the exam" (proportional: hours doable / all work due by then; user-approved).
- Same-task chunks on one day merged (`mergeChunks` in `ui.tsx`, strips "(1/2)"), in Coming up and on the Plan calendar.
- Personal factor rounded to 0.1 at source (`personal.ts`), shown via `factorText()`.
- Combined recovery line at the top of the risk panel (`combinedRecovery()` in `risk.ts`): h/day to fix all at-risk items together; if
  that's above plan capacity + 2h/day, defers the items with the fewest marks per hour.

## Step 1: what was built (earlier session)
### RAG pipeline
- **One command:** `npm run ingest` (all courses), `npm run ingest -- llm`, `--no-topics` (re-index, keep topic map). Script: `scripts/ingest-course.mts`.
- **Material** (`src/lib/rag/material.ts`): `data/courses/intro-to-llms/transcripts/lecture-NN.txt` with header `Lecture:/Date:/Title:/---`
  (the `---` is optional; missing header → number from filename, title "Lecture N"), and `slides/lecture-NN*.pdf` (per page, cited
  "Lecture N slides, p. X"). Files with "sample" in the name are skipped. Chunks: ~150 words, 1-sentence overlap; short lines without a full stop = section headings.
- **Qdrant** (`src/lib/rag/qdrant.ts`, plain REST): collection `ahead-intro-to-llms`, Cloud Inference: dense `sentence-transformers/all-minilm-l6-v2`
  (384-d cosine) + sparse `qdrant/bm25` (IDF), hybrid query = both prefetched (20 each) fused with RRF, top 5. Payload = chunk + `cite` + `topics`.
- **Topic map / lite knowledge graph** → `src/lib/rag/generated/intro-to-llms.json` (lectures + topics with summary, lectures, prerequisite
  ids, chunkCount; no transcript text; committed; read by client + server via `src/lib/rag/courses.ts`, `prerequisitesOf()`).
  - Per lecture: 120b lists ~1 topic per 9 chunks (3-6) with chunk ids; a 2nd small call assigns chunks the first skipped.
  - **Merge (fixed):** the old merge relied on the model echoing "L1:name" keys and silently dropped L2-4. Now the model only groups items by
    short ids (T1…); code keeps every item the model leaves out; same-lecture items stay separate unless near-duplicates; batched if the
    listing exceeds ~2.3k tokens. **Fails loudly** if a lecture has no topic or <90% of chunks were model-assigned; leftovers inherit
    the nearest chunk's topic in the same lecture. Prints lectures + full topic list. `eval/out/merge-check.mts` = synthetic 4-lecture test (21/21 kept).
- Current index: 4 lectures / 152 chunks, but the topic map in the repo is still the **broken pre-fix one** (6 L1-only topics) until the user re-ingests.

### Doubt chat (`/api/chat` → `src/lib/ai/chat.ts`, UI `/course/llm`, nav "Ask a doubt")
- One 120b call (reasoning low) per message: judges the reply to the last check question (understood / partly / not_yet), picks the
  topic, answers at the twin's level for that topic, refreshes a weak prerequisite first, ends with ONE new check question.
- **Levels:** beginner = intuition + analogy, no jargon, define every term; intermediate = standard + example; advanced = precise/formal,
  maths where useful. Also respects styles, depth, mathComfort, prefersCode (from `doubtSlice()`).
- **Re-explain:** on not_yet/partly/"still confused" → one level simpler, approach chosen **in code** (`nextApproach`: worked styles →
  preferred styles → example → step-by-step → analogy → code → formal → visual, skipping tried + failed), UI shows "trying another way: X → Y".
- **Check question** must test only what that answer explained. **Topic** must clearly cover the question, else `"unmatched"` (exact name
  match only); unmatched doubts are logged but never counted toward a topic (`twin.UNMATCHED`) and don't inherit the previous topic.
- **Citations** "Lecture N: Title" + passage; the model's quote is kept only if it really occurs in the excerpt, else the excerpt's opening words.
- Follow-ups (check replies, "still confused") retrieve with the anchor question + reply. Literal `\n` in answers is unescaped.
- Client: verdict → `recordCheck()` (topic checks + approach worked/failed, source `usage`); new question → `logDoubt()`.

### Twin additions (`src/lib/twin.ts`)
- `topics["courseId:topic"] = {level, checks}`, `approaches {worked, failed}`, `pending` (Curator proposals), new source `"chat"`;
  `normalizeTwin()` fills these for older saved states (store key now `hah26-state-v5`). `STYLES` gained `"code"`.
- **`topicLevel()`** order: student/accepted level > weak topic (beginner) > asked ≥3× > ≥2 failed checks > strong topic (advanced) >
  ≥3 passed checks (advanced) > grades > intermediate. **Grade calibration (user-confirmed):** grades alone give only
  beginner (<55%) or intermediate, never advanced (the demo's 8/10 quiz had made every topic "advanced").
- `doubtSlice()`, `curatorContext()`, `proposalBlocked()`, `applyProposal()` (lists only added to; never removes student entries), `rejectProposal()`.

### Twin Curator agent (`/api/curate` → `src/lib/ai/curator.ts`)
- gpt-oss-20b (120b fallback), once per session: "End session" button, leaving the page, or 10 idle min (≥2 student turns).
- Sends student turns verbatim, tutor turns as summaries (topic/level/approach/check, verdict tagged on the reply) + twin slice + locked list + course topics.
- Fields: topic_level, weak/strong_topic, recurring_confusion (needs ≥2 occurrences), approach_worked/failed, doubt_phrasing. No grades field exists.
- Server drops proposals whose evidence isn't verbatim in the student's messages, whose topic isn't a course topic, or with confidence <0.5;
  client drops ones blocked by student-set fields. Cards "Ahead learned something about you" with Accept / Reject; accepted → source `"chat"`.

### UI / misc
- `/course/llm`: chat, verdict badges, citations expand to the passage, topic map (level + hover "why", "builds on", red if prerequisite weak),
  lectures panel (titles from headers), Curator cards, privacy note (`brand.ts PRIVACY_NOTE`, the user's final wording).
- `extractJson` gained `model`, `temperature`, `reasoningEffort`; `store.getState()` added.
- `.gitignore`: real transcripts + slides PDFs ignored, `transcripts/sample-lecture.txt` committed. `.env.example` has empty `QDRANT_URL`/`QDRANT_API_KEY`.
- **Next 16 gotchas:** `/course/[id]` needs `generateStaticParams` (cacheComponents on; `dynamicParams` not allowed) and must read `params`
  inside `<Suspense>` (fixed). Chrome's `scrollIntoView` returns a Promise → never return it from `useEffect` (crashed React).
- Tested: browser e2e (playwright-core in Claude's scratchpad, not the repo): ask → check → Not yet → simpler + other approach → Got it →
  End session → cards → Accept. Eval scripts (gitignored `eval/out/`): `chat-check.mts`, `chat-q.mts`, `curator-check.mts`, `merge-check.mts`, `hdr-check.mts`.

## Earlier sessions (reference)
- **Groq fallback** (`llm.ts`, `statusStream.ts`): 120b → wait retry-after (1.5-6s) → retry → 20b → last good result (in-memory LRU).
  Routes stream NDJSON status lines; `postWithStatus()` on the client. `LLM_NO_FALLBACK=1` for evals.
- **Twin core:** schema (context, academics, behaviour, learning, doubts, goals, proof, sources); behaviour learner from task history
  (≥5 done tasks, never overwrites `you`); `getTwinContext(purpose)`; `internalBufferDays()` (not wired yet, step 3); `demoTwin()`.
- **Seed (user approved all three changes):** Intro to LLMs = 4th course (`llm`, placeholder "LLM 101", placeholder scheme and 10 placeholder
  topics), 29.5h/week budget, past submissions crammed near deadlines (procrastination 0.79, 4-day buffer).
- **Library:** `types.ts`, `dates.ts`, `planner.ts` (`replan()`), `crunch.ts`, `risk.ts`, `personal.ts`, `seed.ts`, `store.ts`, `ai/steps.ts`,
  `ai/handout.ts`, `importHandout.ts`. **UI:** `/` Today, `/plan`, `/upload`, `/course/llm`. Extraction eval: 120b 42/42.
- **Design rules:** the LLM decides what work exists; deterministic code decides when and how risky; every number has a reason.

## Open items
- **The pending LLM steps at the top** (re-ingest, predict, eval + spot-check, demo cache), then a browser check of /course/llm
  (Course material panel, paper toggles, Predicted questions panel) and the Plan page's predictor line, then `npm run build`
  (with the dev server stopped or after the user OKs it).
- Figure images in chat (stretch): image route + `Citation.image` rendering; deploy story for gitignored images.
- `.env.example`: add empty `GROQ_BUILD_MODEL=` and `GROQ_VISION_MODEL=` lines (not done: the user may prefer to edit env files).
- README: past-paper results table from `eval/results/predict-eval.md` (honest small-sample notes), which model built the topic map /
  predictions / demo cache, "model answers are AI-written (no official key)", past-paper text not committed, papers abstract-only by default.
- Real Intro to LLMs code + evaluation scheme (placeholders now). `llm-a1` has no cached AI steps (`eval/gen-seed-steps.mts`, then bump store key).
- Groq/Qdrant retention terms not checked: don't claim anything about retention. Update old "only public course documents go to the AI"
  copy in `UploadView.tsx`, `handout/route.ts` and README.
- Whether `/data/handouts/*.pdf` were already tracked in git: user to check. Truth files `data/handouts/*.truth.json` written by Claude: spot-check.
- **README must say the demo twin's Curator history (5 accepted/rejected entries on Your Twin) is simulated** (user decision).
- **Demo cache still empty:** the 4 stage questions are known (see pending step 5); generate after the re-ingest.
- Seed OS/PPL/TOC are placeholder data: disclose in README. Risk weights hand-set (`EXAM_SEVERITY = 0.35`); risk eval on synthetic students not done.
- README needs team members + roles, the privacy wording, AI testing table. Pitch PDF in `/pitch`. Vercel env vars (incl. Qdrant), deploy before 07:00.

## How to run
```bash
npm install && cp .env.example .env.local     # add GROQ_API_KEY, QDRANT_URL, QDRANT_API_KEY
npm run ingest                                # index course material into Qdrant + rebuild the topic map (resumable)
npm run ingest -- llm --dry-run               # check material (sources, chunks, citations): no AI, no Qdrant
npm run titles                                # push transcript titles to Qdrant + topic map (no LLM)
npm run predict                               # exam predictor (past papers in data/past-papers/intro-to-llms/); --dry-run first
npx tsx eval/predict-eval.mts                 # predictor eval (no LLM) -> eval/results/predict-eval.md
# Build jobs (ingest topics, predict, demo cache) use GROQ_BUILD_MODEL, else GROQ_MODEL, else openai/gpt-oss-120b.
npm run dev                                   # http://localhost:3000  (doubt chat + predictor: /course/llm)
npx tsc --noEmit && npx eslint src scripts && npm run build
npx tsx --env-file=.env.local eval/out/merge-check.mts    # topic merge on a synthetic 4-lecture list (1 LLM call)
npx tsx --env-file=.env.local eval/out/curator-check.mts  # Curator on a synthetic session
npx tsx --env-file=.env.local eval/extract-eval.mts       # extraction accuracy, 120b only (~6 min)
```
