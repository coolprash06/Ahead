# HANDOFF: Ahead (team Riverdale, hah26 EdTech)

Deadline: **Dec 1, 2026, 08:00 Dubai**. Hard stop for coding ~05:00, then README + pitch until 07:30.
Repo: github.com/coolprash06/hah26-riverdale. Read `prd.md` for the hackathon rules (the product has since pivoted, see below).

**Working rules (from the user):**
- **Never run git** (not even read-only). The user commits and pushes. Say when a step is done so they can commit.
- Never print or commit secrets. `.env.local` holds `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `QDRANT_URL`, `QDRANT_API_KEY`.
- Don't make product decisions alone: ask on judgement calls.
- **Don't run `npm run ingest`**: the user runs it in their own terminal and pastes the output.
- **Don't start a dev server**: the user's runs on :3000. Say if it needs a restart.
- Groq free tier ≈ 8k tokens/min per model: keep prompts lean.
- Next.js 16.4 has breaking changes: check `node_modules/next/dist/docs/` before unfamiliar APIs (see `AGENTS.md`).

## Status (Dec 1, after step 3)
Done: planner, Today/Plan, risk engine, crunch forecast, AI task steps, handout upload + extraction eval (42/42), AI Twin core,
step 1 (RAG doubt chat + Curator + topic map), seed aligned to the 15 real topics, off-topic handling, **step 2 (onboarding + Your Twin)**,
UI fixes from the browser review, **rate-limit rework + demo cache**, **step 3 (twin-tuned roadmap)**. All pass `tsc`, `eslint`, `npm run build`.
Store key `hah26-state-v5`. **Next: step 4, exam predictor: the user is bringing a NEW design. Don't build from the old outline below.**
**Waiting on the user:** the 3-4 stage questions for the demo cache; Vercel deploy check (new routes `/api/onboard`, `/api/twin-summary`).

## Build order (user-approved)
1. ~~RAG course chatbot + adaptive explanations + Twin Curator~~ **done**.
2. ~~Onboarding + Your Twin page~~ **done** (see "Steps 2-3").
3. ~~Twin feeds the roadmap~~ **done** (see "Steps 2-3").
4. **Exam predictor: next, new design coming from the user.** (Old outline, superseded: emphasis signals at ingest -> score boosted
   for weak topics -> 120b likely questions with citations, cached.)
5. **Proof before progress.** Submission tasks need a screenshot; vision model checks it; deterministic timestamp-vs-deadline compare.
   "Mark without proof" allowed, counted in `twin.proof.withoutProof`.
6. Stretch, only if everything else is done before 04:30: raise risk for topics with weak prerequisites.

**Cut order if behind:** 5 → 4's question generation (keep ranked topics + citations) → doubt phrasing learning → live onboarding parser (keep form + seeded twin).
**Model routing (user rule):** every product feature uses gpt-oss-120b; never downgrade silently. gpt-oss-20b only for the Curator and
the Your Twin summary (small jobs) and as the labelled backup once the daily quota is gone. `qwen/qwen3.8-27b` for images (verify id).
**Protect the 120b daily quota (200k tokens/day):** Claude's dev tests run with `GROQ_MODEL=openai/gpt-oss-20b LLM_NO_FALLBACK=1` or use
cached results; 120b only for final checks, the demo cache and the live demo.

## Steps 2-3 + rate limits (this session)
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
- Lecture titles still empty: the user fills them and re-ingests (`npm run ingest -- llm`).
- Real Intro to LLMs code + evaluation scheme (placeholders now). `llm-a1` has no cached AI steps (`eval/gen-seed-steps.mts`, then bump store key).
- Groq/Qdrant retention terms not checked: don't claim anything about retention. Update old "only public course documents go to the AI"
  copy in `UploadView.tsx`, `handout/route.ts` and README.
- Whether `/data/handouts/*.pdf` were already tracked in git: user to check. Truth files `data/handouts/*.truth.json` written by Claude: spot-check.
- **README must say the demo twin's Curator history (5 accepted/rejected entries on Your Twin) is simulated** (user decision).
- **Demo cache still empty:** needs the user's 3-4 stage questions, generated once with 120b.
- Seed OS/PPL/TOC are placeholder data: disclose in README. Risk weights hand-set (`EXAM_SEVERITY = 0.35`); risk eval on synthetic students not done.
- README needs team members + roles, the privacy wording, AI testing table. Pitch PDF in `/pitch`. Vercel env vars (incl. Qdrant), deploy before 07:00.

## How to run
```bash
npm install && cp .env.example .env.local     # add GROQ_API_KEY, QDRANT_URL, QDRANT_API_KEY
npm run ingest                                # index course material into Qdrant + rebuild the topic map
npm run dev                                   # http://localhost:3000  (doubt chat: /course/llm)
npx tsc --noEmit && npx eslint src scripts && npm run build
npx tsx --env-file=.env.local eval/out/merge-check.mts    # topic merge on a synthetic 4-lecture list (1 LLM call)
npx tsx --env-file=.env.local eval/out/curator-check.mts  # Curator on a synthetic session
npx tsx --env-file=.env.local eval/extract-eval.mts       # extraction accuracy, 120b only (~6 min)
```
