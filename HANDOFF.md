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

## Status (~02:40 Dubai, Dec 1)
Done: planner, Today/Plan, risk engine, crunch forecast, AI task steps, handout upload + extraction eval (42/42), Groq fallback chain,
AI Twin core, **step 1 (RAG doubt chat + adaptive explanations + Twin Curator + topic map)** incl. the merge fix.
All pass `tsc`, `eslint`, `npm run build`.
**Waiting on the user:** re-run `npm run ingest` (4 lectures, Title lines filled in) and paste the output → show the full topic list →
align seed topics + demo twin levels with the user. **Step 2 not started.**

## Build order (user-approved)
1. ~~RAG course chatbot + adaptive explanations + Twin Curator~~ **done** (below).
2. **Onboarding + Your Twin page (next).** Grades + CGPA + free-text situation → gpt-oss-120b → structured twin; page to view/edit every
   field with its source: "you told us" (`you`) / "inferred" (`inferred`, and `chat` = inferred from chat) / "learned from usage" (`usage`),
   plus the behaviour evidence lines (`learnBehaviour().evidence`), topic levels with their "why", approaches worked/failed.
   A student edit must set the source to `"you"` (the behaviour learner and Curator never overwrite those).
3. **Twin feeds the roadmap.** Reuse `replan()` + risk: `internalBufferDays()` pulls submission deadlines earlier, weak topics / target
   grades raise topic weights, session length sets chunk size, preferred time orders the day. Every change shows its reason.
4. **Exam predictor.** Emphasis signals at ingest (repetition across lectures, cue phrases like "important", chunks per topic =
   `chunkCount`) → score, boosted for twin weak topics → 120b generates likely questions with citations. Cache output.
5. **Proof before progress.** Submission tasks need a screenshot; vision model checks it; deterministic timestamp-vs-deadline compare.
   "Mark without proof" allowed, counted in `twin.proof.withoutProof`.

**Cut order if behind:** 5 → 4's question generation (keep ranked topics + citations) → doubt phrasing learning → live onboarding parser (keep form + seeded twin).
**Model routing:** gpt-oss-120b for extraction/reasoning and the doubt chat; gpt-oss-20b for small jobs (Curator); `qwen/qwen3.8-27b` for images (verify id).

## Step 1: what was built (this session)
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
  `normalizeTwin()` fills these for older saved states (store key unchanged, `hah26-state-v3`). `STYLES` gained `"code"`.
- **`topicLevel()`** order: student/accepted level > weak topic (beginner) > asked ≥3× > ≥2 failed checks > strong topic (advanced) >
  ≥3 passed checks (advanced) > grades > intermediate. **Grade calibration (Claude's call, user to confirm):** grades alone give only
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
- **Re-ingest + topic alignment:** user re-runs ingest → show the full topic list → align seed `llm` topics and demo twin levels / weak
  topics (demo weak "Attention and the transformer" matches no real topic, so the prerequisite refresher won't trigger in the demo yet).
- **Decisions pending from the user:** confirm grade calibration; off-topic questions (e.g. sourdough) currently get a general-knowledge
  answer marked "not from the lectures": decline instead?; stretch "raise risk for topics with weak prerequisites" (~20 min, not built).
- Real Intro to LLMs code + evaluation scheme (placeholders now). `llm-a1` has no cached AI steps (`eval/gen-seed-steps.mts`, then bump store key).
- Groq/Qdrant retention terms not checked: don't claim anything about retention. Update old "only public course documents go to the AI"
  copy in `UploadView.tsx`, `handout/route.ts` and README.
- Whether `/data/handouts/*.pdf` were already tracked in git: user to check. Truth files `data/handouts/*.truth.json` written by Claude: spot-check.
- **README must say the demo twin's Curator history (5 accepted/rejected entries on Your Twin) is simulated** (user decision).
- **Demo cache:** `npx tsx --env-file=.env.local eval/gen-demo-cache.mts "What is quantization?" "…"` with LLM_NO_FALLBACK=1 saves
  120b answers to `src/lib/rag/generated/demo-cache.json`; served only when the daily quota is hit. Rate limits: per-minute = live
  countdown + retry on 120b; daily = demo cache → 20b labelled "backup model". Claude's dev tests use `GROQ_MODEL=openai/gpt-oss-20b`.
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
