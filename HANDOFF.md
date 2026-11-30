# HANDOFF: Ahead (team Riverdale, hah26 EdTech)

Deadline: **Dec 1, 2026, 08:00 Dubai**. Repo: github.com/coolprash06/hah26-riverdale.
Read `prd.md` for the product and the hackathon rules.

**Working rules:**
- The user handles all git and GitHub steps. Never run `git init`, commit or push. Tell them when it's a good moment to commit.
- Never commit secrets. `.env.local` (holds the Groq key) is gitignored; `.env.example` is committed.
- Next.js 16.4 has breaking changes. Check `node_modules/next/dist/docs/` before using unfamiliar APIs (see `AGENTS.md`).

## Status (as of 22:47 Dubai, Nov 30)
Done: setup, data model, seeded demo student, adaptive planner, Today + Plan screens, risk engine,
crunch forecast, AI task steps. Not started: handout upload, exam predictor, evaluation, README, pitch.

## What's built

### Library (`src/lib/`, plain TS; the eval scripts reuse it)
| File | What it does |
|---|---|
| `types.ts` | Data model (`AppState`, `Course`, `Assessment`, `Task`, `Settings`). Workload is in **hours** everywhere. |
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
| `llm.ts` | Groq wrapper: strict structured outputs (zod → JSON schema), `GROQ_MODEL` (default `openai/gpt-oss-120b`), retries once on `GROQ_FALLBACK_MODEL` (`openai/gpt-oss-20b`) on 429. Server-side only, receives public course docs only. |
| `ai/steps.ts` | Prompt + schema for assignment → 4–7 specific steps (shares sum to 100). Reused by the upload flow. |
| `brand.ts` | `APP_NAME = "Ahead"` (working name), tagline, team name. |

### UI (`src/components/`, `src/app/`)
- `AppShell.tsx`: header nav (Today, Plan); footer demo controls ("Skip to next day", "Reset demo").
- `TodayView.tsx` (`/`): RiskPanel on top, then "Do this today" (Done with an hours picker, Not today, undo), Coming up (6 days, explains any overbooked day), "Calibrated to you" card.
- `RiskPanel.tsx`: marks at risk over the next 3 weeks (total + per course), crunch alert, top 3 risk cards (why + recovery + "Add these hours" button when there's a time deficit), "Further out" line.
- `PlanView.tsx` (`/plan`) + `CrunchStrip.tsx`: 8-week crunch bar chart, 4-week day-by-day calendar.
- `ui.tsx`: Card, CourseChip, Badge, `hours()`, `shortName()`.

### Other
- `eval/llm-smoke.mts`: live Groq test (handout table → JSON).
- `eval/gen-seed-steps.mts`: regenerates `seed-steps.json`.
- `eval/out/` (gitignored): scratch checks: `plan-check2.mts` (overbooking + idempotency), `risk-check.mts` (full risk dump), `risk-dyn.mts` (missed vs on-plan days).
- Empty, waiting: `data/handouts/`, `data/past-papers/`, `pitch/`.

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
- Resulting demo (Dec 1):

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
- **Rate-limit fallback not tested** (can't force a 429). The happy path is tested live (2.3s, valid JSON, DD/MM dates, TBA → null).
- **Compres score high but are hidden from the cards.** TOC compre (~70%) only appears in the "Further out" line. Today's cards only show items due within 21 days.
- **Ordering quirk:** filling gaps can put a later-deadline task (e.g. TOC "Read problem set") into a slot before the earlier assessment's next step.
- **Titles can carry chunk suffixes** like "(1/3)". Coming-up rows truncate long titles.
- **"Add these hours to my plan" isn't exercised in the browser.** No near-term item currently has a time deficit.
- **The demo re-seeds when the real date changes,** so progress clicked into the demo is lost the next day. This is intentional, for the demo.
- **Cosmetic:** `TodayView.tsx` indentation is off after edits. Visual polish was deliberately deferred.
- **`seed.pastPapers` is empty.** The exam predictor needs placeholder past papers.
- **The browser test driver isn't in the repo.** It lives in the scratchpad (`playwright-core` driving system Chrome at `C:/Program Files/Google/Chrome/Application/chrome.exe`).
- **A `next dev` from the last session may still be holding port 3000.**

## How to run
```bash
npm install
cp .env.example .env.local                               # add GROQ_API_KEY
npm run dev                                              # http://localhost:3000
npx tsc --noEmit && npx eslint src && npm run build      # checks
npx tsx --env-file=.env.local eval/llm-smoke.mts         # live Groq smoke test
npx tsx --env-file=.env.local eval/gen-seed-steps.mts    # regenerate seed-steps.json (then bump store KEY)
npx tsx eval/out/risk-check.mts                          # dump risk/crunch for the seed (scratch)
```

## What's next (priority order; hard stop 07:30 to share the repo)
1. **Handout upload (2.1):**
   - `/upload` page → PDF → `unpdf` text → `extractJson` (components: name, kind, weightage, date|null, sourceQuote).
   - Review screen with source quotes; TBA flagged, never guessed.
   - Merge into state (`isDemo=false` or add a course) → `generateSteps` for assignments → `replan`.
   - Add a cached fallback result for the demo, plus a sample placeholder handout PDF.
2. **Exam predictor (2.5):**
   - Add placeholder past papers (~5 per course) to the seed.
   - LLM maps questions → syllabus topic ids; a transparent score from frequency + recency + lecture coverage + an overdue bonus.
   - Ranked list with reasons ("in 4 of 5 papers"); feed `topicWeight` into `breakdown()` for revision order.
   - Cache the mappings like `seed-steps.json`.
3. **Evaluation (`eval/`):**
   - Synthetic students with hidden strugglers: fit `RISK_WEIGHTS`, report precision/recall, AUC and days of early warning vs a days-remaining baseline on held-out students.
   - Exam predictor: leave one paper out, hit-rate@k vs frequency-only and random.
   - Extraction accuracy on N handouts. Output a results table for the README and a pitch slide.
4. **README** (all 5 required sections: problem/track, solution + architecture, AI/data + testing, credits, team).
   - Placeholder data disclosure, the `EXAM_SEVERITY` assumption, and setup steps.
   - **Still need from the user: team members + roles.**
5. **Pitch deck PDF in `/pitch`**, then a visual polish pass.
6. **Stretch:** "what if I'm sick Thursday–Friday" (set `settings.unavailable`, replan, show the risk change).
7. **Vercel:** the user imports the repo from GitHub and sets `GROQ_API_KEY`. Confirm the deploy works before 07:00.
