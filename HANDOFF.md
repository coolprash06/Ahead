# HANDOFF: Ahead (team Riverdale, hah26 EdTech)

Deadline: **Dec 1, 2026, 08:00 Dubai**. Repo: github.com/coolprash06/hah26-riverdale.
Read `prd.md` for the product and the hackathon rules.

**Working rules:**
- The user handles all git and GitHub steps. Never run `git init`, commit or push. Tell them when it's a good moment to commit.
- Never commit secrets. `.env.local` (holds the Groq key) is gitignored; `.env.example` is committed.
- Next.js 16.4 has breaking changes. Check `node_modules/next/dist/docs/` before using unfamiliar APIs (see `AGENTS.md`).

## ⚠ Direction change: next session pivots to an "AI Twin" product direction
The user is pivoting the product toward an **"AI Twin"** direction in the next session. The details are
**not decided or written down here yet**: get the brief from the user before building anything. Everything
below describes the planner as built so far. "What's next" was written **before** the pivot, so re-prioritise
it with the user. Don't assume any of it still applies.

## Status (as of ~23:30 Dubai, Nov 30)
Done: setup, data model, seeded demo student, adaptive planner, Today + Plan screens, risk engine,
crunch forecast, AI task steps, **3 risk-panel fixes**, **handout upload (2.1)**, **handout extraction evaluation**.
Not started: exam predictor, risk-score evaluation, README, pitch.
**Not done, despite being on the user's list:** the LLM fallback fix and the `.gitignore` rule for real handouts (see "Open items" below).

## Done this session (Nov 30, ~22:50–23:30)
1. **Fix 1: no more cross-course sums.** The old "≈29 marks at risk" added percentages of different courses' grades. It's now a
   headline, "Up to 10.7% of a course grade at risk" (the worst single course), plus a per-course line ("OS 8.2% · PPL 9.6% · TOC 10.7% of grade at risk").
   The "Further out" line also says "% of <course> grade" instead of "marks". The user approved this wording.
2. **Fix 2: the crunch alert shows on-track vs late.** Green ✓ "On track: your plan starts Wed 2 Dec, before the safe start date of Thu 10 Dec"
   when `planStart <= latestStart`. Red ▲ "Start by …: your plan doesn't start this work until …, which is too late" (or "none of this work
   is scheduled yet") otherwise.
3. **Fix 3: far-out high risk is visible.** Every high-band item beyond the 21-day window gets a collapsed card under "High risk, further out"
   (TOC compre, 72%, now shows). Medium far items stay in the "Further out" line. `RiskCard` takes a `defaultOpen` prop.
4. **Handout upload (2.1):** `/upload` page, `/api/handout` + `/api/steps`, review screen, deterministic import, TBA card on Plan,
   placeholder sample handout + cached fallback. Details are in the tables below. Checked in headless Chrome (sample → add to demo → Today/Plan;
   real OS PDF → review), with no console errors.
5. **Extraction evaluation** on the user's real OS/PPL/TOC handouts: results below and in `eval/results/`.
All of it passes `tsc`, `eslint` and `npm run build`. No git was run by Claude.

## What's built

### Library (`src/lib/`, plain TS; the eval scripts reuse it)
| File | What it does |
|---|---|
| `types.ts` | Data model (`AppState`, `Course`, `Assessment`, `Task`, `Settings`). Workload is in **hours** everywhere. Also `COMPONENT_KINDS` (assessment kinds + `"other"`), kept here so client code doesn't import groq-sdk. |
| `dates.ts` | ISO-date helpers, UTC arithmetic. |
| `rng.ts` | Deterministic PRNG (seed and synthetic data). |
| `breakdown.ts` | Effort estimate per kind/weightage; splits an assessment into ordered tasks of ≤1.5h. Exams → per-topic revision (optionally weighted) + past-paper practice; assignments → AI steps if present, else a generic template. |
| `personal.ts` | Personal estimate-correction factor (actual/estimated hours, shrunk toward 1.0). Demo ≈ 1.35–1.4×. |
| `planner.ts` | `replan()`: pure and idempotent. Missed tasks roll over (+1 deferral); estimates × factor; earliest deadline first (ties: higher weightage); first day with room; steps stay in order. Actions: `completeTask`, `deferTask`, `reopenTask`, `advanceDay`, `syncToday`. |
| `crunch.ts` | Weekly demand (hours due that week) vs capacity; crunch = load > 1 or ≥3 due; latest start date. |
| `risk.ts` | Logistic risk per assessment over 4 signals (pace slip, pressure, deferrals, crunch load) → probability, band, marks at risk, plain-English reasons, recovery steps, risk after recovery, `applyRecovery` (adds extra hours). |
| `seed.ts` | Demo student (OS / PPL / TOC, BITS course codes, **placeholder data**), dates relative to today, scripted slipping history. Ends with `replan()`. |
| `seed-steps.json` | Cached AI step breakdowns for the 5 seed assignments. |
| `store.ts` | localStorage store (`hah26-state-v2`) + `useAppState`. The demo re-seeds when the real date changes; non-demo state rolls missed days over. **Bump the key after seed changes.** |
| `llm.ts` | Groq wrapper: strict structured outputs (zod → JSON schema), `GROQ_MODEL` (default `openai/gpt-oss-120b`), falls back to `GROQ_FALLBACK_MODEL` (`openai/gpt-oss-20b`) on a `RateLimitError`. In practice the groq-sdk's built-in retries (default `maxRetries` 2) wait out the 429 first, so the fallback rarely fires (see "Open items"). Server-side only, receives public course docs only. |
| `ai/steps.ts` | Prompt + schema for assignment → 4–7 specific steps (shares sum to 100). Reused by the upload flow. |
| `ai/handout.ts` | Handout text → evaluation scheme (code, title, components with kind/weightage/date|null/dateText/sourceQuote/brief, syllabus topics with lecture counts). `pdfToText` (unpdf), `trimHandout` (keeps header + course plan + evaluation section under an 18k-char budget). |
| `importHandout.ts` | Pure: `toDraft`, `draftWarnings` (sum ≠ 100, TBA list), `rowIssues` (deterministic check that the weightage and day/month literally appear in the row's quoted handout line), `importHandout(state, draft, "add"|"fresh", steps)`. Same course code replaces the existing course (keeps id + colour). TBA → `dateStatus: "tba"`, date `9999-12-31`, never planned. Past items get no tasks. Exam topic scope: compre = all topics, midsem = first half by lectures, quizzes generic. |
| `sample-handout.json`, `sample-steps.json` | Cached extraction + steps for the placeholder sample handout (demo works offline). |
| `brand.ts` | `APP_NAME = "Ahead"` (working name), tagline, team name. |

### UI (`src/components/`, `src/app/`)
- `AppShell.tsx`: header nav (Today, Plan, Add course); footer demo controls ("Skip to next day", "Reset demo").
- `TodayView.tsx` (`/`): RiskPanel on top, then "Do this today" (Done with an hours picker, Not today, undo), Coming up (6 days, explains any overbooked day), "Calibrated to you" card.
- `RiskPanel.tsx`: headline "Up to X% of a course grade at risk" + per-course line (percentages of different courses are never summed), crunch alert (green "On track" if the plan starts by the safe start date, red otherwise), top 3 near-term risk cards, a "High risk, further out" card for every high-band item beyond 21 days (collapsed), "Further out" line for medium ones.
- `PlanView.tsx` (`/plan`) + `CrunchStrip.tsx`: 8-week crunch bar chart, "Dates still TBA" card (set the date → replan), 4-week day-by-day calendar.
- `UploadView.tsx` (`/upload`): pick PDF or "Try the sample handout" → review screen (editable rows, source quote under each, red "Check this row" from `rowIssues`, TBA badge, total %, topics) → "Add to the demo semester" / "Start my own semester with this course" (demo) or "Add to my plan" → steps via `/api/steps` → summary. Sample falls back to the cached extraction/steps if the API fails.
- API: `POST /api/handout` (multipart `file`, `today`; 4 MB cap; rejects scanned/no-text PDFs), `POST /api/steps` (≤8 assignments, failed ones just use the generic template).
- `ui.tsx`: Card, CourseChip, Badge, `hours()`, `shortName()`.

### Other
- `eval/llm-smoke.mts`: live Groq test (handout table → JSON).
- `eval/gen-seed-steps.mts`: regenerates `seed-steps.json`.
- `eval/out/` (gitignored): scratch checks: `plan-check2.mts` (overbooking + idempotency), `risk-check.mts` (full risk dump), `risk-dyn.mts` (missed vs on-plan days), `panel-check.mts` (per-course %, far-high items, crunch safe/plan start), `import-check.mts` (sample import, re-import replaces, replace-by-code over seed OS, fresh mode, replan idempotency), `pdftext.mts` / `extract-one.mts` (dump PDF text / one live extraction), `eval-20b.log`, `eval-120b.log`.
- `eval/extract-eval.mts`: extraction accuracy on every `data/handouts/*.pdf` with a hand-written `*.truth.json` (+ the placeholder sample, reported separately). Writes `eval/results/extraction.md` (or `extraction-<model>.md` when `GROQ_MODEL` is set). Calls are spaced 30s (`GAP_MS`) because of the free-tier limit.
- `eval/make-sample-handout.mts` (writes `public/sample-handout.pdf`, placeholder Compiler Construction course), `eval/gen-sample-extraction.mts`, `eval/gen-sample-steps.mts` (regenerate the sample caches).
- `data/handouts/`: the user's **real** OS/PPL/TOC handouts + hand-checked truth files. Empty, waiting: `data/past-papers/`, `pitch/`.

## Extraction evaluation results (Nov 30)
Files: `eval/results/extraction.md` (120b) and `eval/results/extraction-gpt-oss-20b.md` (20b). Reference date 2026-12-01, 3 runs per handout, temperature 0, calls spaced 30s.
Truth files (`data/handouts/*.truth.json`) were hand-written by Claude from the PDF text. **The user should spot-check them against the PDFs** before the numbers go in the README or pitch.
- **gpt-oss-120b: 42/42 rows fully correct on the 3 real handouts × 3 runs** (weightage, date, TBA left empty), 0 extra rows, 0 failed calls, 0 false flags, ~4.8s per extraction. Sample: 15/15.
- gpt-oss-20b (the 429 fallback): **3/9 calls failed on real handouts** (Groq `json_validate_failed`: invalid or truncated JSON, "max completion tokens reached"), so 27/42 rows. Every call that returned was fully correct. 120b stays primary; 20b is a last resort only.
- Latency: a single 120b call ≈ 2.7–5s (~3.3k tokens: ~2.5k prompt, ~0.8k completion of which ~0.4k reasoning). Unspaced back-to-back calls took 20–30s each because of SDK rate-limit retries.
- Before the prompt fix, 120b once read "Assignment 1 … 10 20/10" as 20% (date digits as weightage); the sum warning and `rowIssues` exist for exactly that.
- Real-handout quirks covered: `08.10.26, Th3` dates, `%` in weightage, words split across lines, PPL's "To Be Announced" in the *venue* column (date is 03.10), PPL assignment "November last week" (range → TBA), TBA rows.

## Key design decisions
1. **Hours everywhere.** Crunch, risk and the planner share one workload model (suggestion 1).
2. **Marks at risk** = probability × weightage × severity. Severity is 1 for submissions and `EXAM_SEVERITY = 0.35` for exams (assumption: being under-prepared costs about a third of the marks). **The README must state this.**
3. **Pace projection is two-phase:** the recent 14-day pace holds for 7 days, then the student goes back to long-run adherence × study budget. Adherence = share of planned hours done by their first planned day. A one-phase projection made every assessment 92–100% risk.
4. **Risk weights are hand-set** (`RISK_WEIGHTS`). The evaluation block should fit them on synthetic students and report held-out results against a days-remaining baseline.
5. **No task splitting at plan time.** Persisted splits made the plan shift on every recompute. Chunks are capped at 1.5h instead, so they fit the smallest 2.5h weekday after the factor.
6. **The LLM decides what work exists** (extraction, steps); deterministic code decides when it happens and how risky it is. Every number shown comes with a reason.
7. **Privacy:** state lives only in localStorage. Only public course documents go to Groq.

## Seed changes since the first version
- Study budget `[Sun..Sat] = [5,3,3,2.5,3,2.5,6]` (25h/week; it was 20.5h).
- Estimates per % of grade: quiz 0.5, midsem 0.4, compre 0.3 (lowered).
- Added **OS Lab evaluation** (5%, 8 days ago); **OS compre 40% → 35%** so OS still totals 100%.
- `EST_OVERRIDE`: `toc-t2` = 6h, `os-lab` = 4.5h (more recent work → realistic pace).
- Overdue defers set so that after the first replan: OS A2 "Implement FCFS" pushed 3×, SJF 2×; PPL A2 parser (2/2) pushed once.
- Resulting demo (Dec 1, original numbers. A browser run on Nov 30 after this session's changes showed OS A2 73%, PPL A2 75%, TOC assignment 79%, TOC compre 72%, PPL compre 47%):

| Item | Risk | Notes |
|---|---|---|
| OS A2 | ~79% | ~2 days late |
| PPL A2 | ~79% | ~3–4 days late |
| TOC assignment | ~78% | |
| Quizzes | ~38–42% | |
| OS compre | ~17% | |
| TOC compre | ~70% | |

  Crunch weeks: 14 Dec (4 due) and 4 Jan (2 compres).

## Known issues / caveats
- **Groq free tier = 8k tokens/min on gpt-oss-120b; one extraction ≈ 3.3–4.5k tokens.** Back-to-back uploads wait in the SDK's built-in 429 retry (20–30s); the upload screen says so after 8s. Space live demo uploads ~30s apart.
- **Seed OS/PPL/TOC are still placeholder data** and differ from the real handouts (e.g. real OS compre 21 Dec, assignment TBA). Uploading the real OS handout in the demo *replaces* the seed OS course and its slipping history. Decision pending with the user.
- **Real handouts in `data/handouts/` contain faculty names/emails.** See "Open items" (gitignore not done).
- **Ordering quirk:** filling gaps can put a later-deadline task (e.g. TOC "Read problem set") into a slot before the earlier assessment's next step.
- **Titles can carry chunk suffixes** like "(1/3)". Coming-up rows truncate long titles.
- **"Add these hours to my plan" isn't exercised in the browser.** No near-term item currently has a time deficit.
- **The demo re-seeds when the real date changes,** so progress clicked into the demo is lost the next day. This is intentional, for the demo.
- **Cosmetic:** `TodayView.tsx` indentation is off after edits. Visual polish was deliberately deferred.
- **`seed.pastPapers` is empty.** The exam predictor needs placeholder past papers.
- **The browser test driver isn't in the repo.** It lives in the scratchpad (`playwright-core` driving system Chrome at `C:/Program Files/Google/Chrome/Application/chrome.exe`). The latest is `upload.mjs` in this session's scratchpad `driver/` folder. Copy `node_modules/playwright-core` from an older scratchpad if needed.
- The dev server from this session was stopped. Port 3000 should be free.
- Unpdf prints harmless `Warning: TT: undefined function` lines on the real handouts (font hinting).
- `toDraft` title-cases ALL-CAPS titles ("OPERATING SYSTEMS" → "Operating Systems"). LLM topic names vary between runs (sometimes the learning-objective column).

## Open items (requested, NOT done)
1. **`.gitignore` for real handouts: NOT done.** `.gitignore` has no rule for `data/handouts/`, so the real `os/ppl/toc-handout.pdf`
   (with faculty names and emails) **will be committed** by `git add .`. If they should stay local, add e.g. `/data/handouts/*.pdf` (keeping the
   `*.truth.json` files and `.gitkeep`), and check they aren't already tracked. `extract-eval.mts` only needs them locally.
2. **LLM fallback fix: NOT done.** `llm.ts` still constructs `new Groq({ apiKey })` with the SDK default retries, so on a 429 it waits
   (20–30s) and only falls back to 20b once those retries are exhausted. Given 20b fails ~1 in 3 extractions, the options are: keep it as is
   (accurate, slow under load); `maxRetries: 0` on the primary call so it falls back immediately (fast, less reliable); or retry 120b once after a
   short wait, then 20b. **This is a decision for the user.** It's also still not tested with a forced 429.
3. Decision pending: switch the demo seed to the real OS/PPL/TOC data (currently placeholder), or keep the placeholders and disclose them.

## How to run
```bash
npm install
cp .env.example .env.local                               # add GROQ_API_KEY
npm run dev                                              # http://localhost:3000
npx tsc --noEmit && npx eslint src && npm run build      # checks
npx tsx --env-file=.env.local eval/llm-smoke.mts         # live Groq smoke test
npx tsx --env-file=.env.local eval/gen-seed-steps.mts    # regenerate seed-steps.json (then bump store KEY)
npx tsx eval/out/risk-check.mts                          # dump risk/crunch for the seed (scratch)
npx tsx --env-file=.env.local eval/extract-eval.mts      # extraction accuracy (~6 min; RUNS=3, GAP_MS=30000)
GROQ_MODEL=openai/gpt-oss-20b npx tsx --env-file=.env.local eval/extract-eval.mts   # same on 20b
npx tsx eval/make-sample-handout.mts                     # rebuild public/sample-handout.pdf
npx tsx --env-file=.env.local eval/gen-sample-extraction.mts   # re-cache sample extraction (check output: quality varies per run)
npx tsx --env-file=.env.local eval/gen-sample-steps.mts        # re-cache sample steps
```

## What's next (written BEFORE the "AI Twin" pivot: re-check with the user; hard stop 07:30 to share the repo)
1. ~~Handout upload (2.1)~~ done (see above).
2. **Exam predictor (2.5):**
   - Add placeholder past papers (~5 per course) to the seed.
   - LLM maps questions → syllabus topic ids; a transparent score from frequency + recency + lecture coverage + an overdue bonus.
   - Ranked list with reasons ("in 4 of 5 papers"); feed `topicWeight` into `breakdown()` for revision order.
   - Cache the mappings like `seed-steps.json`.
3. **Evaluation (`eval/`):**
   - Synthetic students with hidden strugglers: fit `RISK_WEIGHTS`, report precision/recall, AUC and days of early warning vs a days-remaining baseline on held-out students.
   - Exam predictor: leave one paper out, hit-rate@k vs frequency-only and random.
   - ~~Extraction accuracy~~ done: `eval/results/extraction.md`. Output a combined results table for the README and a pitch slide.
4. **README** (all 5 required sections: problem/track, solution + architecture, AI/data + testing, credits, team).
   - Placeholder data disclosure, the `EXAM_SEVERITY` assumption, and setup steps.
   - **Still need from the user: team members + roles.**
5. **Pitch deck PDF in `/pitch`**, then a visual polish pass.
6. **Stretch:** "what if I'm sick Thursday–Friday" (set `settings.unavailable`, replan, show the risk change).
7. **Vercel:** the user imports the repo from GitHub and sets `GROQ_API_KEY`. Confirm the deploy works before 07:00.
