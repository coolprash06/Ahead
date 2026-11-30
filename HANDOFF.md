# HANDOFF: Ahead (team Riverdale, hah26 EdTech)

Deadline: **Dec 1, 2026, 08:00 Dubai**. Hard stop for coding ~05:00, then README + pitch until 07:30.
Repo: github.com/coolprash06/hah26-riverdale. Read `prd.md` for the hackathon rules (the product has since pivoted, see below).

**Working rules (from the user):**
- **Never run git** (not even `git ls-files`). The user commits and pushes. Say when a step is done so they can commit.
- Never print or commit secrets. `.env.local` holds `GROQ_API_KEY`, `QDRANT_URL`, `QDRANT_API_KEY` (gitignored; `.env.example` is committed).
- Don't make product decisions alone: ask on judgement calls.
- Next.js 16.4 has breaking changes: check `node_modules/next/dist/docs/` before unfamiliar APIs (see `AGENTS.md`).

## Status (~00:45 Dubai, Dec 1)
Done: planner, Today/Plan, risk engine, crunch forecast, AI task steps, handout upload + extraction eval (42/42),
**Groq fallback chain**, **AI Twin core (step 0)**. All pass `tsc`, `eslint`, `npm run build`. No git run by Claude.
Next: the twin pivot build order below, starting with **(1) RAG course chatbot + Twin Curator agent**.

## Step 1 DONE (~02:00): RAG doubt chat + adaptive explanations + Twin Curator
All pass `tsc`, `eslint`, `npm run build`; browser e2e (playwright-core in Claude's scratchpad, not the repo) passed:
ask → check → "Not yet" → re-explained simpler + other approach → "Got it" → End session → Curator cards → Accept → twin source "chat".
- **Ingest:** `npm run ingest` (or `npm run ingest -- llm`, `--no-topics` to keep the topic map). `src/lib/rag/material.ts` parses
  `transcripts/lecture-NN.txt` (header `Lecture/Date/Title/---`; missing header → number from filename, title "Lecture N") and
  `slides/lecture-NN*.pdf` (per page, cited "Lecture N slides, p. X"). ~150-word chunks, 1-sentence overlap, short no-full-stop lines = section headings.
  Files with "sample" in the name are skipped. Topics: one 120b outline call per lecture + one merge call → canonical topics + prerequisite
  edges (lite knowledge graph) → `src/lib/rag/generated/intro-to-llms.json` (no transcript text; committed; imported by client + server).
  Qdrant collection `ahead-intro-to-llms`: dense `all-minilm-l6-v2` + sparse `qdrant/bm25` via Cloud Inference, RRF hybrid (`src/lib/rag/qdrant.ts`, plain REST).
- **Current material:** lecture-01 only (no header yet → "Lecture 1"), 58 chunks, 6 topics (Dense Retrieval Foundations → RAG Foundations →
  Advanced RAG / RAG Evaluation → Agent-Based Automation; Legal/Ethical). **Seed topics NOT changed** (user: wait for all material, show full list first).
- **Chat** `/api/chat` → `src/lib/ai/chat.ts`: one 120b call (reasoning low) judges the reply to the last check question, picks the topic,
  answers at the twin's level for that topic, refreshes a weak prerequisite first, ends with ONE new check question; citations verified
  against the excerpt text (else the excerpt's opening words). Re-explanation approach is chosen **in code** (`nextApproach`) so it always switches.
  Retrieval on follow-ups ("still confused", check replies) uses the anchor question + the reply.
- **Twin additions** (`twin.ts`): `topics[courseId:topic] = {level, checks}`, `approaches {worked, failed}`, `pending` proposals, source `"chat"`.
  `topicLevel()` = student/accepted level > weak topic > asked ≥3× > ≥2 failed checks > strong topic > ≥3 passed checks > grades
  (grades alone give only beginner/intermediate, never advanced) > intermediate. `recordCheck()`, `doubtSlice()`, `curatorContext()`,
  `proposalBlocked()`, `applyProposal()` (lists only added to; never removes student entries), `normalizeTwin()` (old saved twins).
- **Twin Curator** `/api/curate` → `src/lib/ai/curator.ts`, gpt-oss-20b (120b fallback). Runs on "End session", on leaving the page, or after
  10 idle min (≥2 student turns). Tutor turns are sent as summaries (topic/level/approach/check), student turns verbatim. Proposals dropped
  unless the evidence quote is really in the student's messages, topic is a real course topic, confidence ≥0.5, and not blocked by a student-set field.
- **UI** `/course/llm` (nav "Ask a doubt"): chat, verdict badges, "trying another way: X → Y", citations expand to the passage,
  topic map with level + why (hover) + "builds on" (red if prerequisite is weak), "Ahead learned something about you" cards, privacy note (`brand.ts PRIVACY_NOTE`).
- `extractJson` gained `model`, `temperature`, `reasoningEffort` options. `store.getState()` added.
- **Next 16 gotchas hit:** dynamic route needs `generateStaticParams` (cacheComponents is on; `dynamicParams` is not allowed);
  Chrome's `scrollIntoView` now returns a Promise → never return it from `useEffect` (crashed React).
- Not done (stretch): raising risk on topics with weak prerequisites. Demo twin's LLM weak topic "Attention and the transformer" matches no
  real topic yet, so the prerequisite refresher won't trigger in the demo until seed topics are aligned.
- `.gitignore`: real transcripts + slides PDFs ignored; `transcripts/sample-lecture.txt` committed. `.env.example` has empty `QDRANT_URL`/`QDRANT_API_KEY`.

### Step 1 fixes (~02:30, after the user ingested 4 lectures / 152 chunks)
- Old merge silently dropped L2-4 (relied on the model echoing "L1:name" keys; no survival/coverage checks). New ingest: per-lecture
  topics (~1 per 9 chunks, 3-6) + a second call for chunks the first skipped; merge groups by short ids (T1…) and code keeps any item the
  model leaves out; same-lecture items stay separate; batched if the listing is >~2.3k tokens. Fails loudly if a lecture has no topic or
  <90% of chunks were model-assigned; leftovers inherit from the nearest chunk in the same lecture. Prints lectures + full topic list.
  `eval/out/merge-check.mts` tests the merge on a synthetic 4-lecture list (21/21 items kept).
- Chat: topic must clearly cover the question, else `"unmatched"` (exact name match only); unmatched doubts are logged but never counted
  toward a topic (`twin.UNMATCHED`). Check question must test only what that answer explained.
- Header parser tolerates a missing `---`. `/course/[id]` reads params inside `<Suspense>` (Next 16 cacheComponents).

## The pivot: "AI Twin" (approved by the user)
Ahead builds a model of each student (the twin) and every feature uses the slice it needs.
**Dropped:** OULAD training, the separate what-if coach.

**Build order (user-approved, revised at handoff):**
1. **RAG course chatbot + Twin Curator agent.** Doubt chat over Intro to LLMs material (Qdrant Cloud), citations
   (slide/page or video timestamp), answers in the twin's preferred style (`getTwinContext("doubt")`), doubts logged
   back into the twin. **"Twin Curator agent" is the user's term and isn't specced yet: get its definition from the
   user first** (likely: the agent that decides what to write back into the twin from chat/usage; `logDoubt` exists).
2. **Onboarding + Your Twin page.** Grades + CGPA + free-text situation → gpt-oss-120b → structured twin; page to see/edit
   every field with its source ("you" / "inferred" / "usage") and the behaviour evidence lines.
3. **Twin feeds the roadmap.** Reuse `replan()` + risk; twin changes inputs: `internalBufferDays()` pulls submission
   deadlines earlier, weak topics / target grades raise topic weights, session length sets chunk size, preferred time orders the day.
   Every change shows its reason.
4. **Exam predictor.** Emphasis signals computed at ingest (repetition across lectures, cue phrases like "important",
   time spent per topic) → score, boosted for twin weak topics → 120b generates likely questions with citations. Cache output.
5. **Proof before progress.** Submission tasks need a screenshot; vision model checks it's a submission confirmation for
   that assignment, timestamp before the deadline (deterministic compare). **"Mark without proof" is allowed** but counted in
   `twin.proof.withoutProof` (user decision). Study tasks unchanged.

**Cut order if behind (user-approved):** 5 first → 4's question generation (keep ranked topics + citations) → doubt
*phrasing* learning (keep topic counts) → live onboarding parser (form + demo twin).

**Model routing:** gpt-oss-120b extraction/reasoning **and the doubt chat** (user decision); gpt-oss-20b small jobs;
`qwen/qwen3.8-27b` images (verify the exact id on Groq before use); whisper-large-v3-turbo only if voice is added.
Groq free tier ≈ 8k tokens/min **per model**: keep prompts lean (retrieval top-5 ≈ 1.5k tokens; twin slice ≤150 tokens).

**Embeddings: Qdrant Cloud Inference** (free tier includes `sentence-transformers/all-minilm-l6-v2`, 384-d dense, and
`qdrant/bm25` sparse, also on free clusters) → hybrid search, no local model. Fallback: transformers.js MiniLM.
User approved creating collection **`ahead-intro-to-llms`**.

**Privacy wording (proposed, use in UI + README):** "Your twin lives only in your browser. When you use an AI feature,
Ahead sends just the part of your twin that feature needs to our AI provider (Groq) for that one request. Doubt questions
also go to Qdrant to search course material; submission screenshots go to Groq to be checked. Nothing goes to your
university, and Ahead keeps no server-side copy of your twin." **Groq/Qdrant retention terms not checked yet:** don't claim
anything about retention until they are. The old "only public course documents go to the AI" comments in
`UploadView.tsx`, `handout/route.ts` and `brand`/README copy need updating when twin data starts going out.

## Done this session (Dec 1, ~00:00–00:45)
### Groq fallback (`src/lib/llm.ts`, `src/lib/statusStream.ts`)
- SDK retries off (`maxRetries: 0`, 45s timeout). On 429/503/498: wait Groq's `retry-after` (clamped 1.5–6s) → retry
  120b once → gpt-oss-20b → last good result for the identical request (in-memory LRU, 64 entries; lost on restart/cold start).
- `extractJson` takes `onStatus`; result has `source: "primary"|"retry"|"fallback"|"cache"`.
- `statusStream()` makes routes return NDJSON (`status` lines, then `result` or `error`); `postWithStatus()` on the client.
  `/api/handout` and `/api/steps` use it; UploadView shows the live messages and notes backup-model / cached results.
- Tested with forced 429s (`eval/out/fallback-check.mts`, 4 concurrent extractions): chain + messages work, worst case ~9s.
  20b has its own 8k TPM bucket and was exhausted too, so it adds little headroom. Raw Groq errors (contain org id) go to server logs only.
- `LLM_NO_FALLBACK=1` disables retry/fallback/cache; `eval/extract-eval.mts` sets it so accuracy numbers stay 120b-only.

### AI Twin core (`src/lib/twin.ts`)
- **Schema:** `context` (week, situation text), `academics` (CGPA, target, per-course grades/targetGrade/confidence/weak/strong
  topics), `behaviour` (procrastination, eveOfDeadline, preferredStudyTime, sessionLengthMin, adherence, estimateFactor,
  deferralRate, weekendWorker, basedOnTasks), `learning` (styles, depth, prefersCode, mathComfort, language),
  `doubts` (log ≤50, topicCounts, phrasing, recurringConfusions), `goals`, `proof` {verified, withoutProof}, `sources` (field → you/inferred/usage).
- Stored as `AppState.twin` (optional; old states get `emptyTwin`). Store key bumped to **`hah26-state-v3`**.
- **Behaviour learner** `learnBehaviour()` / `refreshTwin()`: pure, recomputed from task history on every `update()`;
  needs ≥5 done tasks; never overwrites a field whose source is "you"; returns plain-English evidence per field.
  Preferred study time comes from `Task.doneHour` (new; set by the Done button), so it stays null until 5 live ticks.
- **`getTwinContext(state, purpose, courseId?)`**, purposes `doubt | roadmap | predictor | steps | proof`: the only path for twin data into prompts.
- **`logDoubt()`**: topic asked ≥3 times → `recurringConfusions` → counted in `weakTopics()`.
- **`internalBufferDays()`**: 0–4 days earlier internal deadlines (eve-of-deadline → 2 + round(2·procrastination), capped 4). Not wired into the planner yet (step 3).
- **`demoTwin()`**: week 11, CGPA 7.4 → 8.0, OS midsem 14/30, weak/strong topics per course, prefers analogy + example, short answers, math 2/5, likes code.
- Check script: `npx tsx eval/out/twin-check.mts` (learned behaviour, evidence, context slices, risk, crunch).

### Seed changes
- **Intro to LLMs = 4th seed course** (`id "llm"`, **placeholder code "LLM 101"**, purple), 10 placeholder topics
  (tokenization … evaluation; align with the real material in step 1). Placeholder scheme: Quiz 1 10% (−25d), Midsem 25% (−18d),
  "Assignment: Build a mini RAG pipeline" 15% (+24d), Quiz 2 10% (+27d), Compre 40% (+34d). OS/PPL/TOC kept.
- **Study budget 25h → 29.5h/week** `[6,4,4,3.5,4,3,7]` (at 25h, four courses put nearly everything at 97–100% risk).
- **Past submissions are now crammed** two tasks a day into the final days (revision stays one a day), so usage data
  matches the twin's "night before" story: procrastination 0.79, eveOfDeadline true → 4-day buffer; adherence 0.79,
  estimate factor 1.37, session 90 min, deferral rate 0.27.
- Resulting risk (ref. date Dec 1): OS A2 71%, PPL A2 67%, TOC compre 94%, PPL compre 89%, LLM compre 77%,
  TOC assignment / TOC quiz / LLM assignment / LLM quiz 2 ~51–52% (medium), OS compre 40%. Crunch weeks: 14 Dec (4 due, load 0.92)
  and 4 Jan (3 compres, load 1.55). **The user approved none of these three seed changes explicitly yet: confirm.**
- `llm-a1` has no cached AI steps (`seed-steps.json`), so it uses the generic template. Regenerate with `eval/gen-seed-steps.mts`, then bump the store key.

## Open items / caveats
- **Course material:** `data/courses/intro-to-llms/` has only `transcripts/lecture-01.txt` so far. Need slides/notes PDFs,
  YouTube links (for timestamp citations), and **the path to the user's existing YouTube transcript code** (ask).
- **Twin Curator agent:** defined by the user and built (see Step 1 DONE).
- **Real Intro to LLMs code + evaluation scheme:** ask; replace the placeholders.
- `/data/handouts/*.pdf` is in `.gitignore`, but whether those PDFs were **already tracked** wasn't checked (needs git; user to run `git ls-files data/handouts`).
- The step-1 plan wording estimated ~4h45 of work against ~4h30 left; expect to cut per the cut order.
- Truth files `data/handouts/*.truth.json` were written by Claude: user should spot-check before README/pitch numbers.
- Seed OS/PPL/TOC remain placeholder data (differ from the real handouts): disclose in README.
- Risk weights are hand-set; `EXAM_SEVERITY = 0.35` (README must state it). Risk-score evaluation on synthetic students: not done (may be cut).
- Demo re-seeds when the real date changes (intentional). Browser test driver lives in a scratchpad, not the repo (playwright-core + system Chrome).
- Unpdf prints harmless `TT: undefined function` warnings. Ordering quirk: gap filling can place a later-deadline task first.
- Still needed for the README: **team members + roles**. Pitch PDF goes in `/pitch`. Vercel: user sets env vars, confirm deploy before 07:00.

## Unchanged from before (reference)
- **Library (`src/lib/`):** `types.ts` (hours everywhere), `dates.ts`, `rng.ts`, `breakdown.ts`, `personal.ts` (estimate factor),
  `planner.ts` (`replan()` pure/idempotent; actions), `crunch.ts`, `risk.ts` (logistic over pace slip, pressure, deferrals, crunch;
  reasons + recovery), `seed.ts`, `store.ts`, `ai/steps.ts`, `ai/handout.ts`, `importHandout.ts`, `brand.ts` (`APP_NAME = "Ahead"`).
- **UI:** `/` Today (RiskPanel + do-this-today), `/plan` (crunch strip, TBA card, 4-week calendar), `/upload` (handout → review → import).
- **Extraction eval:** 120b 42/42 rows on 3 real handouts × 3 runs, ~4.8s each; 20b 27/42 (3/9 calls failed JSON). `eval/results/`.
- **Design rules:** the LLM decides what work exists; deterministic code decides when and how risky; every number has a reason.

## How to run
```bash
npm install && cp .env.example .env.local     # add GROQ_API_KEY (+ QDRANT_URL, QDRANT_API_KEY)
npm run dev                                   # http://localhost:3000
npx tsc --noEmit && npx eslint src && npm run build
npx tsx eval/out/twin-check.mts               # twin + risk dump for the seed (scratch, gitignored)
npx tsx --env-file=.env.local eval/out/fallback-check.mts   # forces 429s (uses quota)
npx tsx --env-file=.env.local eval/extract-eval.mts         # extraction accuracy, 120b only (~6 min)
npx tsx --env-file=.env.local eval/gen-seed-steps.mts       # regenerate seed-steps.json (then bump store KEY)
```
