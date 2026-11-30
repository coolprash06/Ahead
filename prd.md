# PRD — hah26 Hackathon (EdTech Track)

## 0. Hackathon Rules (must follow)

### Deadline
- **Dec 1, 2026, 8:00 AM (Dubai time)**
- No secrets or API keys in any commit (use `.env`, add it to `.gitignore`, provide `.env.example`)

### Repo
- One repo per team, named `hah26-<teamname>` (team name: TBD)
- Shared with the organizers before the deadline
- Commits only after the Nov 16 kickoff
- Must be a runnable prototype with setup steps
- Pitch deck as a PDF in `/pitch`

### README must include
1. Problem and chosen track (EdTech)
2. Solution and architecture
3. AI / data component: what it does, why it's needed, how it was tested
4. Datasets, models and libraries credited
5. Team members and roles

### Judging (100 points)
- Innovation and Problem Fit: 25
- AI / Data Component: 25 (mandatory, must be meaningful, not bolted on)
- Technical Execution: 20
- Impact and Feasibility: 15
- Pitch and Demo: 15

### AI component must be one of
- A model: classify, generate, detect or recommend
- A predictive feature: forecast, score or prioritise from data
- An insight layer: turn raw data into decisions users can act on

### Pitch format (5 min + 3 min Q&A)
1. Problem: who struggles and why it matters (~1 min)
2. Demo: working prototype, live (~2 min)
3. AI / data: what the model does and how it was tested (~1 min)
4. Impact: who benefits and what we'd build next (~1 min)

---

## 1. Product Summary

A website that helps university students get through assignment and exam season by spotting trouble before it hits.

**Target user:** university students only (no university/admin side).

**Core idea:** an AI-powered planner that adapts on its own, predicts overloaded weeks, warns students when they're slipping, and predicts likely exam topics.

---

## 2. Features

### 2.1 Handout upload (setup)
- Student uploads course handout PDFs (BITS handouts contain the evaluation schedule: component, weightage, dates)
- AI extracts all deadlines, exams and weightages automatically
- Result: semester planned in seconds, without typing in deadlines

### 2.2 Adaptive plan
- Breaks each assignment into small daily tasks
- If a day is missed, reshuffles the remaining work automatically
- Always shows a clear "do this today" on one Today screen

### 2.3 Crunch-week forecast
- Looks across all courses and flags overloaded weeks (e.g. "Week 12: 3 deadlines + a quiz")
- Warns weeks in advance and suggests when to start each task

### 2.4 Early warning (risk score)
- Predicts the risk of each assignment being finished late
- Signals: tasks repeatedly pushed back, work piling up near the deadline, crunch-week overlap, days remaining
- Gives a recovery plan with a plain-English reason (e.g. "At this pace you'll finish PPL 2 days late. Here's how to recover.")

### 2.5 Exam question predictor
- Input: past papers + syllabus/lecture slides for a course
- Output: ranked list of likely topics/questions, with reasons (e.g. "appeared in 4 of 5 past papers")
- Feeds the plan: high-probability topics are scheduled first during revision

### 2.6 Learns from results (FUTURE, slides only, not built)
- Once grades are known, they act as a reward signal
- System learns which study strategies work for which students
- Framing if asked: contextual bandit (a simpler form of RL)
  - State: workload, how far behind, days left
  - Action: which strategy/plan to suggest
  - Reward: final grade

---

## 3. Design Principles
- **Features are connected, not separate:** exam predictor → plan priority; crunch forecast → risk score; risk score → plan rebalance
- **Every prediction is explained:** never show a bare number; always show "why"
- **Privacy:** data stays with the student, nothing shared with the university
- **Seeded demo student:** a realistic 3rd-year CS student (e.g. OS + PPL + TOC) with a few weeks of slipping history, so every feature has something to show immediately

---

## 4. AI / Data Testing Plan (needed for README + pitch)
- **Risk score:** tested on a synthetic dataset of simulated students, some secretly set up as strugglers. Measure how many late assignments it predicts correctly and how many days early.
- **Exam predictor:** hide one real past paper, predict from the remaining papers + syllabus, measure how many predicted topics actually appeared.
- **Handout extraction:** run on several real handouts, check extracted dates/weightages against the originals.
- Present results as a simple table in the README and on one pitch slide.

---

## 5. Tech Stack (proposed, to confirm)
- Frontend + backend: Next.js (TypeScript)
- LLM: Groq
- Deployment: Vercel
- Storage: local storage / simple JSON (no login needed for the demo)
- Built with Claude Code

---

## 6. Scope Priority (time is limited)
1. **Must build:** 2.1 Handout upload, 2.2 Adaptive plan, 2.4 Early warning, 2.5 Exam predictor
2. **Build simple:** 2.3 Crunch-week forecast (counting deadlines per week)
3. **Slides only:** 2.6 Learns from results

---

## 7. Open Questions
- Team name and members/roles
- Which course(s) to use for the demo (need real handouts + past papers)
- Final confirmation of tech stack

---

## 8. Instructions for Claude Code
- Read this PRD fully before writing any code.
- First, review the idea and suggest improvements: stronger innovation angles, gaps, risks, and anything judges might poke holes in. Do NOT start building until the team approves the suggestions.
- Then propose a build plan ordered by Section 6, sized to fit before the deadline.
- Never commit secrets. Keep the repo structure compliant with Section 0.