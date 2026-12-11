<div class="cover">

# Ahead: An Agentic AI Tutor for Verifying and Teaching from Lecture Material

**Technical Report: Take-Home Assignment 3**

Introduction to LLMs

**Prashanth Ananthakrishnan**<br>2024A7PS0329U

BITS Pilani Dubai Campus<br>11 December 2026

GitHub: [github.com/coolprash06/Ahead](https://github.com/coolprash06/Ahead)

</div>

<!-- TOC -->

## Abstract

Students often revise from material they cannot fully trust: automatic lecture transcripts with garbled technical terms, and personal notes copied from chatbot explanations. Ahead is an AI tutor that checks this material before teaching from it. Its agent mode, *Agent Lessons*, uses seven agents that share one state. They compare the student's notes with the lecture and the textbook, report gaps and contradictions, propose a plan for approval, teach it section by section, and check every sentence against the sources before it is shown. Claims that the course material cannot settle go to the web through a custom MCP server, and only results the student approves are used.

The system is built with LangGraph.js, Groq-hosted gpt-oss models and hybrid retrieval in Qdrant. It was evaluated on ten scenarios covering incomplete requests, conflicting sources, changed requirements and tool failures. The latest completed run of each passes all of its checks (46 in total). Each has one counted run, on scenarios that were also used for tuning, so the results show that the mechanisms work. They are not a measured success rate.

## 1. Introduction

### 1.1 Problem

My revision material for this course has two weak points.

- **Lecture transcripts.** I record lectures as text with Wispr Flow. Speech recognition gets technical terms wrong: in one transcript, "prompt-based" became "phone Tanish".
- **Personal notes.** My notes are explanations from ChatGPT that I selected and saved. They may have gaps, and they may carry over an error the chatbot made.

Reading the notes again does not reveal these problems, because a missing topic is invisible and a wrong statement looks as confident as a right one. Finding them means comparing three sources by hand: transcript, notes and textbook.

### 1.2 Motivation

A general chatbot does not solve this. It answers from its own training data, does not know what the lecturer said, and can add new errors to the notes. What is needed is a tutor that treats the student's material as something to be *checked*, shows where every statement comes from, and says so when the sources do not settle a question.

### 1.3 Intended users

Ahead is meant for students who revise from lecture transcripts and self-made notes, especially notes taken from AI explanations. It is set up for one course, *Introduction to Large Language Models*. The same design would fit any course that has transcripts and a textbook.

## 2. Proposed solution

The student opens **Agent Lessons** and says what they want to learn, for example "Teach me fine-tuning and quantization". The agents then:

1. ask a question first if the subject or the depth is missing;
2. compare the lecture with the student's notes, and search the textbook;
3. join everything into one cited topic map, with gaps and contradictions;
4. let the student decide which source to follow where they disagree;
5. propose a lesson plan and wait for approval;
6. teach one section at a time, after removing every sentence the sources do not support;
7. check doubtful claims, on the web if necessary, using approved results only;
8. export the session as revision notes, after approval.

This is useful in three ways. The student sees what the notes **lack**, not only what they contain. Every statement that remains carries a **citation** to a lecture passage, a textbook page or an approved web result. And the process is **visible**: a live plan and a trace show which agent did what, and why.

Ahead also has a *Study* mode, which answers single questions from the same material, and an *AI Twin*, a learner profile stored in the browser. Both existed before the agent mode. The Tutor reads the twin to adapt depth and style, but never changes it. This report is about Agent Lessons.

## 3. Why an agentic system

The steps needed depend on the request and on what is found along the way. A lesson needs all sources compared; a doubtful claim needs only a check; a contradiction needs a decision from the student; a failed tool needs a way around it. A single prompt cannot do this, and neither can a fixed chain of calls.

**Table 1.** Ahead compared with the two conventional alternatives.

| Aspect | Conventional chatbot | Predefined LLM workflow | Ahead (agentic) |
|---|---|---|---|
| Vague request | Usually guesses and answers | Runs the same steps anyway | Asks one clarifying question; code blocks any plan without a subject |
| Choice of steps | One answer per message | Fixed when it is written | The Planner chooses the work per request (Table 4) |
| Use of sources | Model memory, or one retrieval | One fixed retrieval step | Separate analysis of lecture, notes and textbook, then matching |
| Contradictions | Often merged into one answer | Not handled unless foreseen | Flagged with both citations; the student decides |
| Wrong statements | Shown to the student | Shown, unless a check is built in | A separate Verifier removes them, or sends the draft back |
| Change of mind | Earlier work is only chat history | Restart | Revised plan that keeps finished tasks |
| Tool failure | Error, or a made-up answer | The chain stops, or follows a fixed fallback | Another tool, a new plan, or an open "not confirmed" |
| Control | None before the answer | Usually none | Plan, sources, web results and export need approval |

The cost is real: a lesson takes 10 to 20 model calls where a chatbot needs one. For a single quick question, the Study mode is the better tool. The agent mode pays off when material has to be compared and checked.

## 4. System architecture

![Figure 1. System architecture. Blue: agents. Green: tools. Yellow: data stores. Agents hand work over through the shared state; every task starts and ends at the Planner, which also pauses for the student's decisions.](diagrams/architecture.png)

The browser sends each message or approval to one API route, `/api/agent`. The route runs one turn of the agent graph and streams status lines and trace events back while the agents work. The graph is a LangGraph `StateGraph` with the seven agents, one node that runs tools, and six nodes that pause for the student.

### 4.1 Data flow of a lesson

1. **Request.** The Planner reads the message. If it names no subject, the graph pauses with a question. Otherwise the Planner adds preparation tasks to the plan.
2. **Preparation.** The Class Material Analyst reads the lecture and the notes; the Resource Analyst searches the textbook for the topics the first one found; the Matcher joins both reports. Each passage gets one number for the whole session. That number is the citation the student later sees.
3. **Decision.** If sources contradict each other, the student chooses which one counts. The choice is stored and passed to the Planner, the Tutor and the Verifier.
4. **Plan.** The Planner turns the topic map into teaching and export tasks. Nothing runs before approval.
5. **Teaching.** The Tutor drafts a section from the approved plan and its evidence. The Verifier checks the draft and publishes what holds up.
6. **Checks.** A claim goes to the Verifier and, if it stays open, to the Web Validator, the MCP server and the student's approval.
7. **Export.** The Tutor fills in the export request. After approval, the tool creates the file.

## 5. The agents

### 5.1 Responsibilities

**Table 2.** The seven agents. "Large" is gpt-oss-120b and "small" is gpt-oss-20b, the default models.

| Agent | Responsibility | Reads | Writes | Tools | Model |
|---|---|---|---|---|---|
| **Planner** | Understands the request, asks, plans, schedules, replans | Message, goal, topic map, plan, failures | Goal, plan, proposal, question | None | Large; small after failures |
| **Class Material Analyst** | Compares lecture and notes; repairs misheard terms | Subject, pasted notes | Topics, corrections, gaps, note claims, contradictions | `read_class_material` | Large |
| **Resource Analyst** | Finds passages in textbook and slides | Subject, lecture topics | Relevant passages per topic, what is missing | `knowledge_base_search` | Small |
| **Matcher** | Joins both reports; compares facts across sources | Both reports and their passages | Topic map, conflicts | `knowledge_base_search` | Large |
| **Tutor** | Writes one section at a time; prepares the export | Task, evidence, conflict choice, twin | Draft (never published directly), export request | `export_notes` | Large; small for the export form |
| **Verifier** | Judges every sentence and checks claims | Draft, its evidence, claim | Published section, removed sentences, verdict | `knowledge_base_search`, `calculate` | Small |
| **Web Validator** | Checks what the course material cannot settle | Claim, approved web results | Verdict with web citation | MCP: `web_search`, `wikipedia_search` | Small |

### 5.2 Collaboration through shared state

Agents never call each other. Each reads what it needs from the shared state, writes a structured result and returns control. Later agents depend on these results:

- The Resource Analyst builds its queries from the **topics** the Class Material Analyst found in the lecture.
- The Matcher compares the **facts extracted from the notes** with the textbook passages.
- The Planner writes tasks that point to **topic-map entries**; these determine which passages the Tutor receives.
- The Verifier's **reasons for rejection** go back to the Tutor for a rewrite.
- The Verifier can add a **new task** for the Web Validator when a claim stays open.

![Figure 2. A handoff in the second live run. The Verifier (step 24) finds that the course material does not settle the claim; the Planner schedules task t7, and the Web Validator connects to the MCP server.](screenshots/06a-verifier-hands-to-web-validator.png)

### 5.3 Why they are distinct agents

The agents differ in more than their prompts:

- **Different tools.** Only the Web Validator can reach the web, only the Verifier can calculate, only the Tutor can export.
- **Different information.** The Verifier judges a draft by the evidence passages. The Web Validator judges only by the results the student approved.
- **Different powers.** The Tutor cannot publish; only the Verifier can. The Planner cannot teach or search.
- **Opposed goals.** The Tutor is asked to explain well, the Verifier to find what is not supported. One agent in both roles would be marking its own work.
- **Different results.** Every agent fills a schema of its own, which code validates before the next agent uses it.

## 6. RAG pipeline

![Figure 3. The RAG pipeline, from indexing to the checked answer.](diagrams/rag-pipeline.png)

### 6.1 Knowledge base

**Table 3.** Contents of the index, from the resource manifest in the repository.

| Source type | Files | Chunks | Examples |
|---|---|---|---|
| Lecture transcripts | 4 | 152 | Fine-Tuning, Memory and Quantization |
| Slides | 6 | 218 | Week 1: LLM Introduction |
| Personal notes | 8 | 151 | Intro to LLM's PPT 1 |
| Research papers | 5 | 254 | Attention Is All You Need |
| Textbook sections | 5 | 359 | *AI Engineering*: Finetuning |
| **Total** | **28** | **1,134** | |

For the demo, `DEMO_MODE` limits the agents to four of these sources: Lecture 3, my notes on it, the fine-tuning section of the textbook, and Lecture 2, the only lecture that mentions MCP.

### 6.2 Chunking and embeddings

- Transcripts, notes and textbook pages are split at sentence ends into chunks of **about 150 words with one sentence of overlap**. A new section heading starts a new chunk.
- Slides become one chunk per page; very short pages are merged.
- Each chunk keeps its source, section and page, so that a citation can name the lecture or the printed page.
- Figures in notes are captioned by a vision model and indexed as text.
- Embeddings are computed inside Qdrant Cloud: **all-MiniLM-L6-v2** (384 dimensions, cosine) for meaning, and **BM25** for exact terms. No local model is needed.

### 6.3 Retrieval

`knowledge_base_search` takes one to four queries written by the agent. For each one:

1. Dense and BM25 search return 20 candidates each, combined with **reciprocal rank fusion**.
2. A second dense search covers only the lecturer's material, so that the long textbook cannot push it out.
3. Results are weighted by source type. Transcripts and slides count most, the textbook less.
4. If even the closest passage has a cosine similarity **below 0.27**, the search counts as empty. This threshold comes from measurements in the project: off-topic questions reached 0.25, real ones started around 0.3.

`read_class_material` works differently. It takes the lecture and notes passages closest to the subject, up to a word limit, and returns them in reading order, so the analyst can follow the lecture's argument.

### 6.4 Citations and prevention of unsupported information

Retrieval alone does not stop a model from adding things. Ahead uses several barriers:

1. The Tutor receives only numbered passages and has to cite them. Citations to passages it was not given are deleted.
2. The Verifier judges **every sentence** and has to copy 4 to 15 words from the passage that supports it.
3. **Plain code** then looks for that quote in the passage. If it is not there, the sentence can still stay when the named passage contains all its numbers and at least 70% of its words. Otherwise it is removed, whatever the model said.
4. Removed sentences stay visible, struck through and with the reason.
5. If more sentences fail than hold up, the draft goes back to the Tutor once. If nothing can be confirmed, the section is not shown.

### 6.5 The Verifier on errors nobody planted

![Figure 4. Second live run: a section with citations, the student's choice on the conflict, and a sentence the Verifier removed on its own.](screenshots/05b-verifier-removed-sentence.png)

In the live demo the Verifier removed one of five sentences without any planted error (Figure 4): "The evidence does not specify how many exponent or mantissa (significand) bits each format contains." It is a natural example of the mechanism at work, but a mild one. The sentence is a remark about the sources and not a false fact, and the Verifier's own reason ("No passage specifies exponent or mantissa bits") agrees with it. Its instructions allow such remarks to stay, so this removal was stricter than necessary, though harmless.

The `lesson` run contains a more telling case. The Tutor wrote that fine-tuning often yields "higher accuracy than prompt engineering alone". No passage said so. The Verifier removed the sentence and asked for a web check. The web results did not settle the claim either, and it was marked **not confirmed**. A plausible statement from the model's memory was kept out of the lesson.

## 7. Tools and the MCP server

### 7.1 The tools

Ahead has six functional tools. An agent requests a tool through native function calling; a separate graph node runs it, records call and result in the trace, and returns the outcome.

| Tool | What it does | Used by | How and when it is chosen |
|---|---|---|---|
| `read_class_material` | Reads lecture and notes passages on a subject | Class Material Analyst | Always the first step of this agent, called by code: there is nothing to decide without the material |
| `knowledge_base_search` | Hybrid search over the index | Resource Analyst, Matcher, Verifier | The agent writes the queries and decides whether a second search is worth it |
| `calculate` | Exact arithmetic with its own parser | Verifier | Offered only when a draft contains a calculation |
| `web_search` | DuckDuckGo search through MCP | Web Validator | The agent picks a tool from the list the server offers |
| `wikipedia_search` | Wikipedia search through MCP | Web Validator | For established concepts, or when the other tool fails |
| `export_notes` | Creates a PDF or Markdown file | Tutor | Proposed when the plan reaches an export task; runs only after approval |

Other function names in the traces, such as `submit_verdicts` or `submit_topic_map`, are how agents hand in structured results. They are not counted as tools here.

Two examples of tool decisions from the traces: in `lesson`, the Resource Analyst found that scaling laws were missing from its first search and searched again with new queries. In `search-failure`, the Web Validator switched from `web_search` to `wikipedia_search` after an error. `calculate` was not called in any of the saved live traces; its parser is covered by the offline tests.

### 7.2 The custom MCP server

The web tools come from a small server in the repository, `mcp/web-search-server.mjs`, built with the official MCP TypeScript SDK. The app starts it as a child process and talks to it over standard input and output. It was built because the ready-made servers did not fit: one needs the Bun runtime, others rely on scraping packages or need Python on the machine. This one needs no API key and no extra installation.

- **Discovery.** The Web Validator asks the server which tools it offers and passes that list to the model. Another search server can be used through `MCP_WEB_SERVER` without changing the agent.
- **Privacy.** Of the session, the server sends out only the search query, and the agent is told never to include anything about the student. The server process does not receive the app's API keys.
- **Limits.** It returns at most five results with title, address and snippet, not whole pages.

![Figure 5. Second live run: results of the MCP tool web_search, waiting for the student. Nothing is used without approval.](screenshots/06-web-results.png)

## 8. Planning and execution

### 8.1 Breaking a goal into tasks

A plan is a list of tasks of seven kinds: `class`, `resources`, `match`, `teach`, `export`, `check` and `web_check`. Each has an agent, instructions, dependencies, a status and an attempt counter. The Planner's model proposes the tasks. Code then turns them into a plan that can run: unknown or circular dependencies are removed, sections depend on the preparation, and an export depends on all sections.

![Figure 6. First live run: plan v1 with agents and dependencies ("after t3", "after t4"), waiting for approval.](screenshots/04-plan-v1.png)

### 8.2 Deciding what to do next

![Figure 7. The Planner's loop. The model interprets messages and failures; plain code picks the next task.](diagrams/planner-loop.png)

Scheduling is deliberately plain code: the next task is the first pending one whose dependencies are settled. Checks come first, because they concern what is on screen. The model is used where judgement is needed: what a message means, how to structure a lesson, and how to react to a failure.

The path therefore differs between requests:

**Table 4.** Tasks that actually ran in four recorded sessions.

| Session | Order of tasks | What shaped the path |
|---|---|---|
| `claim` | check → web check | Only a claim to verify: no analysts, no lesson |
| `tutor-error` | resources → teach | Short question: lecture and notes not compared; the draft went back to the Tutor once |
| `lesson` | class → resources → match → teach → **web check** → teach → export | The Verifier added a web check in the middle |
| Demo | class → resources → match → teach → **check** → **web check** → export | The student's claim added two tasks; the export was replaced |

### 8.3 Tracking progress

The plan panel shows each task with its agent, dependencies and status: pending, running, done, failed or skipped. The trace panel lists every decision, tool call, result and approval, with model, time and tokens.

![Figure 8. Second live run: the live plan (2 of 3 done) and the trace. Both analysts reuse their saved reports, because topic and material have not changed.](screenshots/02c-cache-reuse.png)

### 8.4 Replanning after a change of mind

In the demo, plan v1 ended with a PDF export. After the section and the claim check, I wrote: "Change of plan: I don't need the PDF any more. Export my notes as Markdown instead." The Planner proposed plan v2: **six tasks kept, one added, one removed**. Finished work and its evidence stayed, and v2 needed a new approval before it ran.

![Figure 9. From plan v1 to plan v2 in the demo. Green: finished and kept. Red: removed. Blue: added.](diagrams/plan-versions.png)

![Figure 10. Second live run: the revised plan shows what is kept, added (+) and removed (-).](screenshots/08-plan-v2.png)

### 8.5 Replanning after a failure

When a task fails, the Planner can retry it, continue without it, plan around it or ask the student. A task gets at most two attempts, and after three failed tasks the student is always asked, so it cannot replan forever. In `export-failure`, the PDF export was forced to fail. The Planner judged the failure permanent and proposed plan v2 with a Markdown export, which was approved and completed (Section 11.3).

## 9. Human in the loop

The graph stops at six points. Each is a LangGraph `interrupt()`: the session waits and later resumes exactly there.

| Pause | What the student decides | Approve | Edit | Reject |
|---|---|---|---|---|
| **Clarifying question** | Topic and depth | The answer becomes the goal | Free text instead of the suggestions | – |
| **Conflict** | Follow source A or B, show both, or check on the web | The choice applies to plan, lesson and exported notes | – | – |
| **Plan** | Whether this lesson should run | Tasks start | Remove tasks, or describe a change and get a new proposal | The Planner revises with the reason, or asks what to do instead |
| **Web results** | Which results count as evidence | All are used | Only ticked results are used; a comment can be added | None are used; the claim stays "not confirmed" |
| **Export** | Whether and how a file is created | The file is created | Change title or format first | The task is skipped; a reason goes to the Planner |
| **Proceed** | When to go on after a section | Next task | – | – |

At every pause the student can also type a message instead. The Planner then decides whether it is a question, a claim to check or a change of plan.

Two steps reach beyond the session: the web search and the creation of a file. No file is created and no web result is used without approval. The search query itself is sent before the student is asked; approval covers the *use* of the results.

![Figure 11. First live run: the request "teach me this" names no subject, so the Planner asks before any other step.](screenshots/01-clarifying-question.png)

![Figure 12. First live run: the topic map marks what is missing in the notes, and the conflict card asks which source to follow. The note "FP16 stores every number in 4 bytes" was pasted in as a deliberate test.](screenshots/03-topic-map-conflict-card.png)

![Figure 13. Second live run: the student edits the web results and keeps two of five.](screenshots/07a-edit-web-results.png)

![Figure 14. Second live run: the verdict "Not true", with a citation to an approved result.](screenshots/07-not-true-web-citation.png)

![Figure 15. Second live run: the student changes the title of the export before approving it.](screenshots/09-export-card-edited.png)

In the live demo I used the answer, choose, approve, edit and message options. **Reject** was not used there; rejected plans are tested with the scripted model (Section 12.1).

## 10. Technologies used

| Area | Technology | Why |
|---|---|---|
| Agent framework | LangGraph.js 1.7 | Shared state, routing between agents, `interrupt()` and resume, in the same language as the app |
| Language models | Groq: `gpt-oss-120b`, `gpt-oss-20b` | Function calling on a free tier; each model has its own quota |
| Backup model | Google Gemini Flash | For when Groq's daily quota runs out; not used in any reported run |
| Vector database | Qdrant Cloud | Hybrid search and embeddings in one service |
| Embeddings | all-MiniLM-L6-v2 and BM25 | Meaning and exact terms |
| Tool protocol | Model Context Protocol, TypeScript SDK 1.32 | Standard interface to the web-search tools |
| Web app | Next.js 16, React 19, TypeScript, Tailwind CSS | Interface and API in one project |
| Validation | Zod | Schemas for tool arguments and agent results |
| Documents | pdf-lib, unpdf | Creating PDF exports, reading PDFs |

## 11. Implementation details

### 11.1 Key modules

| File | Role |
|---|---|
| `src/lib/agents/graph.ts` | The graph: agent nodes, tool node, six pauses |
| `src/lib/agents/state.ts` | Shared state, evidence numbering, quote check, model choice per agent |
| `src/lib/agents/planner.ts` | Decisions on messages and failures, scheduling |
| `src/lib/agents/plan.ts` | Plan logic in plain code: dependencies, next task, differences between versions |
| `classAnalyst.ts`, `resourceAnalyst.ts`, `matcher.ts`, `tutor.ts`, `verifier.ts`, `webValidator.ts` | The six specialist agents (same folder) |
| `src/lib/agents/tools.ts`, `calculate.ts`, `notes.ts` | Tool schemas and what the tools do |
| `src/lib/agents/mcp.ts`, `mcp/web-search-server.mjs` | MCP client and MCP server |
| `src/lib/agents/cache.ts` | Saved analyst reports per topic |
| `src/lib/agents/failures.ts` | Forced tool failures and injected claims, for tests |
| `src/lib/rag/` | Chunking, indexing, hybrid search, ranking |
| `src/lib/llm.ts` | Model calls, rate-limit handling, fallback models |
| `src/app/api/agent/`, `src/components/agent/` | API route and the Agent Lessons screen |
| `eval/` | Scenarios, checks, offline tests, saved traces |

### 11.2 Design choices

- **Code guards what must not depend on the model.** Examples: no plan without a subject, pasted notes are always compared, "supported" needs a quote that exists.
- **Each pause is a node of its own.** LangGraph runs a node again from the top when it resumes, so no model call may come before an interrupt in the same node.
- **Two model sizes.** Searching and checking run on the small model, planning and teaching on the large one. This spreads the load over two quotas.
- **Saved reports.** The analysts' results are stored per topic and reused until the material or the notes change. Matching, planning, teaching and checking are never cached.
- **Quoted material is fenced off.** Passages and web results are marked as evidence, and the agents are told never to follow instructions inside them.

### 11.3 Execution traces

**Trace 1: a claim is checked, first in the course material, then on the web** (second live run, steps 18 to 31, shortened).

| # | Who | What happened |
|---|---|---|
| 18 | Planner | `check_claim`: the student asks whether MCP hosts are the same as MCP servers |
| 19 | Planner | Next: t6 → Verifier |
| 21 | Verifier | Calls `knowledge_base_search` with "MCP hosts", "MCP servers", "MCP host server difference" |
| 22 | Tool | 2 passages from Lecture 2 |
| 23 | Verifier | Not confirmed: the course material does not define hosts or servers |
| 24 | Verifier | Hands the claim to the Web Validator |
| 25 | Planner | Next: t7 → Web Validator (t6 settled) |
| 26 | Web Validator | MCP server connected: it offers `web_search`, `wikipedia_search` |
| 28 | Web Validator | Calls `web_search` with "MCP hosts same as MCP servers" |
| 29 | Tool | 5 results |
| 30 | Student | Approved 2 of 5 web results |
| 31 | Web Validator | Contradicted: hosts and servers serve different roles [13] |

**Trace 2: a forced tool failure leads to a new plan** (`export-failure`, steps 4 to 13, shortened).

| # | Who | What happened |
|---|---|---|
| 4 | Tutor | Calls `export_notes` with format `pdf`, after approval |
| 5 | Tool | Error: `export_notes:pdf` failed (simulated with `FORCE_TOOL_FAILURE`) |
| 6 | Planner | "The PDF export failed and is likely permanent; we will export the notes as Markdown instead." |
| 7 | Planner | Revised plan v2: 2 kept, 1 added, 0 removed |
| 8 | Student | Approved plan v2 |
| 9 | Planner | Next: t3 "Export notes as Markdown" → Tutor |
| 11 | Student | Approved the export as Markdown |
| 13 | Tool | `fine-tuning-overview.md` (1 KB) |

The full traces of all scenarios are in `eval/traces/`.

![Figure 16. End of the second live run: all seven tasks are done, the export is ready, and the trace has 40 steps and 15.8k tokens.](screenshots/10-trace-pane.png)

## 12. Evaluation

### 12.1 Method

The checks read the recorded state and trace, not the model's own account. For example, "only approved results were used" compares the citations with the student's recorded choice. The evidence comes from three kinds of runs:

- **Live demo.** One session in the app, used by hand, with real models, real index and real web search. Four scenarios are checked on this single recording.
- **Eval runs.** A script plays the student and talks to the real agents. Three scenarios ran from start to finish. Three failure scenarios start right before the failing tool, with everything earlier prepared.
- **Scripted model.** `npm run test:agents` runs the real graph with a stand-in for the model and for Qdrant. It tests the orchestration, including rejected plans, and says nothing about answer quality. It passed when this report was written (11 December 2026). These tests are *not* counted among the ten scenarios.

All evals use the demo topic and its four sources. Earlier attempts that failed or were cut off by the daily quota are not in the table; they are listed in `eval/results.md`.

Some errors were planted on purpose (**fault injection**): a wrong note about FP16, two false sentences in a Tutor draft, and tool failures forced with an environment variable.

### 12.2 Results

**Table 5.** Latest completed run of each scenario.

| # | Scenario | What it tests | Type of run | Checks | Result |
|---|---|---|---|---|---|
| 1 | Incomplete request | "teach me this" leads to a question first | Live demo | 3/3 | Pass |
| 2 | Conflicting sources (planted note) | Flagged; the student's choice decides the lesson | Live demo | 4/4 | Pass |
| 3 | Requirement change | Plan v2 keeps finished work and is approved again | Live demo | 4/4 | Pass |
| 4 | Wrong claim during a lesson | Course first, then approved web results | Live demo | 5/5 | Pass |
| 5 | Normal lesson | Whole path from three sources to the export | Eval, full run, 169 s | 8/8 | Pass |
| 6 | Wrong claim on its own | Same check without a lesson | Eval, full run, 6 s | 5/5 | Pass |
| 7 | Error in the Tutor's draft (planted) | Two false sentences never reach the student | Eval, full run, 31 s | 4/4 | Pass |
| 8 | One MCP tool is down (forced) | Switches to the other search tool | Eval, partial, 2 s | 4/4 | Pass |
| 9 | MCP server unreachable (forced) | Claim stays "not confirmed", nothing made up | Eval, partial, 1 s | 5/5 | Pass |
| 10 | PDF export fails (forced) | Planner replans to Markdown | Eval, partial, 1 s | 4/4 | Pass |

The four areas named in the assignment are covered: changing requirements (3), incomplete information (1), tool failures (8 to 10) and conflicting information (2, 4, 6).

![Figure 17. The checks on the recorded live demo.](screenshots/11a-demo-eval-pass.png)

![Figure 18. The scenarios "one MCP tool is down" and "MCP server unreachable".](screenshots/11c-search-failure-pass.png)

![Figure 19. The scenario "PDF export fails": the Planner's recovery and the checks.](screenshots/11b-failure-evals-pass.png)

### 12.3 Cost per lesson

**Table 6.** Lesson with two sections and an export, without a web check. Recorded answers were replayed through the old and the new code; hidden reasoning is not counted, so billed numbers are higher.

| Version | Model calls | Tokens | Change |
|---|---|---|---|
| Before optimisation | 12 | 28,136 | |
| After, first lesson on a topic | 12 | 24,142 | -14% |
| After, same topic again (saved analyst reports) | 8 | 13,886 | -51% |

The live demo used **13 calls and 15.8k tokens** as reported by the provider, with saved analyst reports. The failure scenarios used 2 calls (0.8k tokens), 1 call (1.1k) and 3 calls (2.1k). For the three full eval runs, token use was not recorded.

### 12.4 Discussion

**What the evaluation shows.** The agents ask when information is missing, keep finished work when the goal changes, and recover from three kinds of tool failure without inventing a result. The Verifier caught both planted sentences, and the planted note was flagged against the textbook. Web evidence was limited to the results the student had approved.

**What it does not show.** Each scenario has one counted run, and the models are not deterministic. Prompts and code were improved on the same scenarios, so this is a regression check, not a success rate. The checks test the process; nobody has graded whether the lessons are good. Scenarios 5 to 7 ran before the last changes to the code and have not been repeated.

## 13. Challenges faced

### 13.1 The bug found in the live demo

In the first live run, I asked whether MCP hosts are the same as MCP servers. The check failed twice with an error from Groq, and the claim never reached the web.

![Figure 20. First live run: the Verifier's call fails (step 28). The Planner goes on without it and marks the claim "Not confirmed" (step 29). The raw error text was still shown to the student.](screenshots/06b-real-tool-failure-planner-recovers.png)

- **Cause.** To save tokens, the demo mode had been cut to one search per check. The Verifier's prompt still mentioned a second one. The model asked for `knowledge_base_search` although the request no longer offered it, and Groq rejects the whole answer in that case (400, `tool_use_failed`).
- **How the Planner recovered.** It decided by itself to continue, marked the claim as not confirmed instead of guessing, and the lesson could go on. When I asked for a web check, the claim went through the same step and failed the same way. The recovery was safe, but it did not reach the goal.
- **Why the tests missed it.** The scripted stand-in never asked for a tool it was not offered.
- **Fix.** Prompts now name only what is possible on that turn. Used-up tools stay in the request, and calling one returns a reminder instead of an error. A failed check always goes on to the Web Validator. The student sees a short sentence, and the full error stays in the trace.
- **Proof.** The stand-in now refuses unknown tools as Groq does: the new test failed before the fix and passes since. In the second live run, the same question reached the web and was answered (Figure 14).

### 13.2 Other challenges

| Challenge | Cause | Fix |
|---|---|---|
| Tool calls were rejected again and again | Models left out optional fields that the schema required | Optional fields have defaults and are optional in the schema |
| Lessons emptied the daily quota | 28,000 tokens per lesson; the same material was analysed every time | Saved analyst reports, shorter passages, output limits |
| A lecture plus notes did not fit into one call | 8,000 tokens per minute, prompt and answer together | Only the closest passages are read, in reading order |
| Tasks vanished from a revised plan | The model reused the id of a finished task | A task counts as a repeat only if id, kind and title match |
| Endless replanning | The model kept planning around the same broken tool | Two attempts per task; after three failures the student is asked |
| Pasted notes were sometimes not checked | "Check my notes" was treated as a quick question | Code makes sure that pasted notes are always compared |
| The Tutor expanded MCP as "Model-to-Client Protocol" | gpt-oss-20b filled in the abbreviation from memory | The Verifier treats expansions as claims that need a passage |
| A false sentence carried a citation | The app only checked that the cited passage existed | A quote is required, and code looks for it |
| Correct sentences were removed | The Verifier paraphrased instead of quoting | Numbers and words of the sentence are compared as a second chance |
| No ready-made MCP server fitted | Extra runtimes or scraping packages | A small server of my own |
| An eval check passed without testing anything | "Only approved results were used" is also true without a web search | Checks now require that the event took place |

## 14. Limitations and possible improvements

### 14.1 Limitations

**Evaluation**

- The evals are partly tuned on the same scenarios they report, with one counted run each, and all on one topic.
- Not every earlier attempt succeeded. A separate version of the conflict scenario never completed successfully: one attempt failed a formatting check, one skipped the notes analysis, and one ran out of quota. The scenario passed later, in the live demo.
- The conflicting note and the errors in the Tutor's draft were **deliberate tests**. In my real notes on this topic the agents found gaps but **no natural contradiction**. How often they catch errors that nobody planted has not been measured.
- The four demo scenarios come from one session, used by the person who built the system.
- The natural removal in the demo concerned a harmless remark and was stricter than necessary (Section 6.5).

**Answer quality**

- The Verifier is a language model too. In `tutor-error` it let through a sentence describing "agent cards" as part of MCP; they belong to A2A, another protocol in the same lecture passage.
- It also removes correct sentences. In `lesson`, the sizes of FP16 and FP64 were removed although the lecture states them. The check was relaxed afterwards.
- In the demo, the Web Validator **cited only one of the two approved sources** [13], although the description of a server as a "wrapper" comes from the other one. The code requires one valid quote per verdict, not one per statement.
- The demo lesson repeats the wrong FP16 size next to the correct one ("One source states…"). It is attributed and marked as a conflict, but a clearer correction would be better.

**Web search**

- When `web_search` was down, the **Wikipedia fallback returned irrelevant results**, such as "Minecraft modding". They stopped at the approval step, so nothing wrong was used, but the claim would have stayed open. Recovery here means a working tool, not a useful answer.
- Only snippets are read, so "not confirmed" is a common result.

**Operation**

- Groq's free tier allows 8,000 tokens per minute and 200,000 per day for each model. A lesson can pause for up to a minute, and a handful of lessons use up a day.
- Agent Lessons has only been tested locally. Sessions live in memory and are lost when the server restarts.
- The course material cannot be published, so others have to index their own.

### 14.2 Possible improvements

- Measure the Verifier on a labelled set of true and false sentences it was not tuned on, with several runs each.
- Require a quote for every sentence of a web verdict, and cite each source used.
- Let the Web Validator read the approved pages, and judge relevance before showing results.
- Store sessions in a database, so they survive a restart and the agent mode can be hosted reliably.
- Test with other students and compare what they remember.

## 15. Deployment

The source code is at [github.com/coolprash06/Ahead](https://github.com/coolprash06/Ahead). The agent features are meant to be run **locally**. They start an MCP server as a child process, keep sessions in memory, and depend on free-tier limits that several users would exhaust quickly.

1. Install Node.js 20.9 or newer. Get a free Groq API key and a free Qdrant Cloud cluster.
2. `git clone https://github.com/coolprash06/Ahead.git`, then `cd Ahead`
3. `npm install`
4. Copy `.env.example` to `.env.local` and fill in `GROQ_API_KEY`, `QDRANT_URL` and `QDRANT_API_KEY`.
5. Put course files under `data/` and run `npm run ingest` once.
6. `npm run dev`, then open `http://localhost:3000/agent`. The MCP server starts by itself.

The app is also hosted at [ahead-pied.vercel.app](https://ahead-pied.vercel.app/). It was deployed there for the Study mode and the AI Twin. The Agent Lessons page opens there too, but the agent mode has **not been tested** on the hosted version, so please evaluate it locally.

## 16. Conclusion

Ahead applies agentic AI to a problem I have as a student: revision material that may be incomplete or wrong. Seven agents with separate tools and powers compare the sources, plan with the student, teach, and check their own work. The path through the system depends on the request, on what is found, and on what the student decides.

The most useful lesson was that reliability came from the limits around the models: quotes that code can check, approvals before web results are used or files are created, and rules that do not depend on a prompt. The live bug showed the same thing from the other side. The Planner handled a failure nobody had planned for safely, but only a code change could fix it. The next step is a measured evaluation on errors that nobody planted.

## 17. References and acknowledgements

**Models**

- OpenAI gpt-oss-120b and gpt-oss-20b, served by Groq: all agent calls in the reported runs. <https://console.groq.com/docs>
- Google Gemini Flash: building the topic map of the course material; configured as a backup for the agents, not used in the reported runs. <https://ai.google.dev>
- Qwen (`qwen3.8-27b`), served by Groq: the default model for captioning figures during indexing.
- sentence-transformers/all-MiniLM-L6-v2 and Qdrant BM25, run by Qdrant Cloud Inference. <https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2>

**Services and protocols**

- Qdrant Cloud, vector database. <https://qdrant.tech>
- Model Context Protocol and its TypeScript SDK. <https://modelcontextprotocol.io>
- DuckDuckGo and Wikipedia, searched through the MCP server. <https://duckduckgo.com>, <https://www.wikipedia.org>
- Vercel, hosting of the web app. <https://vercel.com>

**Libraries**

- LangGraph.js and LangChain Core, agent graph. <https://github.com/langchain-ai/langgraphjs>
- Next.js, React, TypeScript, Tailwind CSS: web application. <https://nextjs.org>
- groq-sdk, Zod, pdf-lib, unpdf, tsx, ESLint: model access, validation, PDF handling, scripts, code checks
- three.js, React Three Fiber and postprocessing: the 3D avatar outside the agent mode
- Geist, Geist Mono and Press Start 2P, from Google Fonts: fonts of the interface. <https://fonts.google.com>
- Mermaid: diagrams in this report. <https://mermaid.js.org>

**Course material and data**

- Chip Huyen, *AI Engineering*, O'Reilly Media, 2025. Selected sections are indexed for personal study.
- Lectures of the course Introduction to LLMs, BITS Pilani Dubai Campus, transcribed with Wispr Flow, and two slide decks (LLM Introduction, Prompt Engineering).
- Four slide decks from Stanford CS224N, *Natural Language Processing with Deep Learning*, by Christopher Manning and Tatsunori Hashimoto: word vectors (two), language models and RNNs, LSTMs. <https://web.stanford.edu/class/cs224n/>
- My own notes, selected from ChatGPT explanations.
- Vaswani et al., "Attention Is All You Need", arXiv:1706.03762.
- Sahoo et al., "A Systematic Survey of Prompt Engineering in Large Language Models: Techniques and Applications", arXiv:2402.07927.
- White et al., "A Prompt Pattern Catalog to Enhance Prompt Engineering with ChatGPT", arXiv:2302.11382.
- Wang et al., "History, Development, and Principles of Large Language Models: An Introductory Survey", arXiv:2402.06853.
- "The evolution of language models: From N-Grams to LLMs, and beyond", *Natural Language Processing Journal* 12, 2025, 100168.
- Web result cited in the demo: "What is the difference between an MCP host, client, and server?", nhimg.org.

The course material itself is not part of the submitted project.

**Use of AI tools.** Claude Code and ChatGPT were used in the development of this project, which the course allows. This report was drafted with Claude Code from the repository, the saved traces and the screenshots.

## Appendix A. Setup and reproduction

### A.1 Setup

The complete project is at [github.com/coolprash06/Ahead](https://github.com/coolprash06/Ahead). It needs Node.js 20.9 or newer, a Groq API key and a Qdrant Cloud cluster (both have free tiers). Follow the steps in Section 15. Folder names for course files are described in `src/lib/rag/material.ts`. Optional settings, all explained in `.env.example`:

| Variable | Effect |
|---|---|
| `DEMO_MODE=1` | Only the files of the demo topic, shorter excerpts; records each session in `eval/out/demo/` |
| `GEMINI_API_KEY` | Backup model when Groq's daily quota is used up |
| `AGENT_CACHE=0` | Analysts always start fresh |
| `MCP_WEB_SERVER` | Command of another MCP search server |
| `FORCE_TOOL_FAILURE` | Makes a tool fail, for example `web_search`, `mcp` or `export_notes:pdf` |
| `INJECT_TUTOR_CLAIM` | Adds a false sentence to the Tutor's draft |

The sources used with `DEMO_MODE` are listed by key in `src/lib/agents/scope.ts`. With other course files, change that list or leave `DEMO_MODE` empty.

### A.2 Reproducing the demo

Set `DEMO_MODE=1`, run `npm run dev` and open `/agent`.

1. Open "Add my own notes to check" and paste: `Half precision (FP16) stores every number in 4 bytes.`
2. Send: `teach me this`
3. Answer: `Number formats FP32 and FP16: a short overview in one section, then export my notes as a PDF.`
4. On the conflict card, follow the textbook. Then approve plan v1.
5. After the section, send: `My friend says MCP hosts are the same thing as MCP servers. Is that right?`
6. On the web results, choose Edit and keep two results about hosts and servers.
7. Send: `Change of plan: I don't need the PDF any more. Export my notes as Markdown instead.`
8. Approve plan v2. On the export card, edit the title and apply the changes.

The models are not deterministic, so wording and web results can differ. The plan and trace panels stay visible throughout, so each step of the agents can be followed, not only the result.

**Table 7.** What the demonstration shows, and where.

| Aspect | Step | What can be seen |
|---|---|---|
| Functionality | 1 to 8 | From a vague request to exported revision notes (Figure 16) |
| Agent collaboration | 3, 4, 5 | Analysts → Matcher → Planner → Tutor → Verifier; Verifier → Web Validator (Figure 2) |
| RAG | 3, 4 | Gaps, topic map and section with citations to lecture and textbook page (Figures 4, 12) |
| Tool use | 5, 6, 8 | Knowledge-base search, MCP web search, export, each in the trace (Figures 5, 16) |
| Decision-making | 2, 5 | Asks before planning; course material first, then the web (Figures 2, 11) |
| Adaptation | 5, 7 | Two checks added in the middle of the lesson; plan v1 becomes v2 (Figures 9, 10) |
| Human control | 4, 6, 8 | Conflict choice, plan approval, web results and export edited (Figures 13, 15) |

### A.3 Tests and evals

```bash
npm run test:agents               # offline checks and scripted-model tests, no AI quota
npm run eval:agents               # real models: scenarios that have not passed yet
npm run eval:agents -- lesson     # one scenario, also if it has passed
npm run eval:agents -- --demo     # checks the last recorded demo session, no AI quota
```

Scenario names: `lesson`, `claim`, `tutor-error`, `search-failure`, `mcp-down`, `export-failure`. Results go to `eval/results.md`, traces to `eval/traces/`.

## Appendix B. Requirements compliance checklist

### B.1 Mandatory requirements

| Requirement | Status | Section | Files | Evidence |
|---|---|---|---|---|
| **1. Requirement understanding:** natural language, objective, missing information, follow-up questions | Met | 4.1, 9 | `planner.ts`, `graph.ts` | Fig. 11; scenario 1 |
| **2. RAG:** knowledge base, retrieval, references, no unsupported information | Met; the Verifier can still err (14.1) | 6 | `src/lib/rag/`, `tools.ts`, `verifier.ts` | Figs. 3, 4; scenarios 5, 7 |
| **3. Multi-agent:** at least three specialised agents that exchange information | Met: seven agents | 5 | `state.ts`, one file per agent | Figs. 1, 2; Table 2 |
| **4. Tool calling:** at least three functional tools, chosen by the agents | Met: six tools; `calculate` not used in a saved live trace | 7 | `tools.ts`, `mcp.ts`, `mcp/` | Figs. 5, 18; Trace 1 |
| **5. Planning and execution:** tasks, dependencies, progress, next step, adapting | Met | 8 | `planner.ts`, `plan.ts` | Figs. 6 to 10; Trace 2; Table 4 |
| **6. Human in the loop:** review, modify, approve; approval for external consequences | Met; "Reject" tested only with the scripted model | 9 | `graph.ts`, `PauseCard.tsx` | Figs. 6, 10 to 15 |
| **7. Evaluation:** several scenarios, effectiveness, limitations | Met; one run each | 12, 14 | `eval/` | Table 5; Figs. 17 to 19 |

### B.2 Submission requirements

| Requirement | Status | Where |
|---|---|---|
| Problem, motivation, intended users | Met | Section 1 |
| Proposed solution and why it is useful | Met | Section 2 |
| Architecture with diagram | Met | Section 4, Figure 1 |
| Agent responsibilities | Met | Section 5 |
| RAG pipeline | Met | Section 6 |
| Tools | Met | Section 7 |
| Planning and execution mechanisms | Met | Section 8 |
| Technologies and implementation details | Met | Sections 10, 11 |
| Screenshots | Met | Figures 2, 4 to 6, 8, 10 to 20 |
| Execution traces | Met | Section 11.3, `eval/traces/` |
| Evaluation | Met | Section 12 |
| Comparison with chatbot and predefined workflow | Met | Section 3, Table 1 |
| Limitations and possible improvements | Met | Section 14 |
| Complete source code, configuration and dependency files | Met: on GitHub, branch `main` | [github.com/coolprash06/Ahead](https://github.com/coolprash06/Ahead); `package.json`, `package-lock.json`, `.env.example` |
| Supporting resources | Partly met: the course material is copyrighted and not included | Section 14.1 |
| README: overview, setup, installation requirements, how to run, how to reproduce the demo | Met | `README.md` |
| No keys or passwords | Met: keys are read from `.env.local`, which is not committed | `.gitignore`, `.env.example` |
| Deployment link or local instructions | Met: local instructions; agent mode not tested on the hosted version | Section 15 |
| Demonstration: functionality, collaboration, RAG, tools, decisions, adaptation, visible process | Partly met: steps and recorded trace provided; the demonstration itself is held as the instructor specifies | Appendix A.2, Table 7, `eval/traces/demo.md` |
| Acknowledgement of datasets, models, APIs, libraries and resources | Met | Section 17 |

### B.3 Evaluation criteria

| Criterion | Where it is addressed | Main evidence |
|---|---|---|
| Quality and relevance of the problem | Section 1 | Real errors in real transcripts; three sources to compare |
| Proposed solution | Sections 2, 3 | Table 1 |
| System architecture | Section 4 | Figure 1 |
| Multi-agent collaboration | Section 5 | Table 2, Figure 2, Trace 1 |
| RAG implementation | Section 6 | Figures 3, 4, Table 3 |
| Tool integration | Section 7 | Six tools, two through a custom MCP server |
| Planning and execution | Section 8 | Figures 6 to 8, Table 4 |
| Adaptability | Sections 8.4, 8.5 | Figures 9, 10, Trace 2 |
| Human-in-the-loop mechanisms | Section 9 | Six pauses, Figures 11 to 15 |
| Evaluation | Section 12 | Table 5: 10 scenarios, 46 checks |
| Documentation | This report, `README.md` | |
| Overall functionality | Section 11.3, Appendix A.2 | Figure 16, Table 7 |
| More than chained LLM calls or a fixed workflow | Sections 3, 8.2 | Four different task orders in Table 4 |
