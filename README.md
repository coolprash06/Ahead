# Ahead

Source code: [github.com/coolprash06/Ahead](https://github.com/coolprash06/Ahead) ·
Technical report: [THA3_Report_Prashanth_Ananthakrishnan.pdf](docs/report/THA3_Report_Prashanth_Ananthakrishnan.pdf)

Ahead is an AI tutor for the course *Introduction to Large Language Models*. It answers from the course material
(lecture transcripts, slides, notes, papers, textbook) with citations, and adapts to an **AI Twin**: a profile of how
you learn and what you have mastered, stored only in your browser.

There are two ways to study:

- **Study** (`/`): ask single questions. Each answer is pitched at your level and ends with a check question.
- **Agent Lessons** (`/agent`): seven agents compare your own notes with the lecture and the textbook, point out gaps
  and contradictions, plan a lesson for your approval, teach it section by section, and check every sentence against
  the sources before you see it.

This README is mostly about Agent Lessons.

## The agents

| Agent | Responsibility | Tools it can call |
|---|---|---|
| **Planner** | Understands the request or asks about it, decides which material has to be looked at, plans the lesson, picks the next task, replans after a change of goal or a failure | none: it only decides |
| **Class Material Analyst** | Compares the lecture transcript with your notes: topics, speech-recognition errors, gaps, contradictions | `read_class_material` |
| **Resource Analyst** | Searches the textbook and slides for those topics | `knowledge_base_search` |
| **Matcher** | Joins both reports into one cited topic map and flags statements that can't both be true | `knowledge_base_search` |
| **Tutor** | Writes one section at a time from the approved plan, adapted to your twin (read-only) | `export_notes` |
| **Verifier** | Checks every sentence of the Tutor, and claims you ask about. Only the Verifier publishes a section | `knowledge_base_search`, `calculate` |
| **Web Validator** | Checks on the web what the course material can't settle | the search tools of an MCP server: `web_search`, `wikipedia_search` |

The agents differ in more than their prompts: each has its own tools, its own input, and a structured result the others
build on. They never call each other. They read from and write to one shared state
([state.ts](src/lib/agents/state.ts)): goal, plan, numbered evidence, reports, topic map, contradictions, drafts, trace.

**The path is not fixed.** The Planner decides per request. A lesson uses all the analysts; a quick question only the
Resource Analyst; a doubtful claim goes straight to the Verifier, and to the web only if the course material doesn't
settle it. Drafts can go back to the Tutor, checks can add tasks, and your decisions change what comes next.

**Framework:** [LangGraph.js](https://github.com/langchain-ai/langgraphjs), because the backend is TypeScript
(Next.js) and LangGraph provides the shared state, the routing between agents, and `interrupt()` to stop for the
student and resume later.

## Architecture

```mermaid
flowchart TD
    S([Student]) -->|message| P["<b>Planner</b><br/>understand · plan · schedule · replan"]

    subgraph Prepare["Prepare: read-only"]
        C["<b>Class Material Analyst</b><br/>lecture vs my notes"]
        R["<b>Resource Analyst</b><br/>textbook and slides"]
        M["<b>Matcher</b><br/>topic map · contradictions"]
    end

    subgraph Teach["Teach: after approval"]
        T["<b>Tutor</b><br/>drafts a section"]
        V["<b>Verifier</b><br/>checks every sentence"]
        W["<b>Web Validator</b><br/>checks open claims"]
    end

    P -->|task| C & R & M & T & V & W
    C & R & M -->|report| P
    T -->|draft| V
    V -->|too little holds up| T
    V -->|verified section| P
    V -->|not in the sources| P
    W -->|verdict| P

    C --- RC[read_class_material]
    R & M & V --- KB[knowledge_base_search]
    V --- CA[calculate]
    T --- EX[export_notes]
    RC & KB --- Q[("Qdrant: RAG<br/>dense + BM25")]
    W <-->|MCP client SDK, stdio| MCP["<b>MCP server</b><br/>web_search · wikipedia_search"]
    MCP --- NET["DuckDuckGo · Wikipedia"]
    EX --- F["PDF / Markdown"]

    subgraph You["Waits for the student"]
        H0{{Clarifying question}}
        H1{{Which source to follow}}
        H2{{Approve / edit / reject the plan}}
        H3{{Proceed}}
        H4{{Approve web results}}
        H5{{Approve the export}}
    end

    P <--> H0 & H1 & H2 & H3
    MCP --> H4 --> W
    T --> H5 --> EX
```

How the main behaviours work:

- **Vague requests.** The Planner asks before doing anything if no subject is named. Code also enforces it: there is no
  plan without a subject, and no lesson without a depth (taken from your twin if it is known there).
- **Cited evidence.** Every passage gets one number for the whole session, with its lecture, or its document and page.
  A search counts as empty when even the closest passage is too far from the query (cosine similarity below 0.27).
- **Verified sentences.** The Verifier judges each sentence and has to quote the passage that supports it. Plain code
  then looks for that quote (or the sentence's own numbers and words) in the passage. What can't be confirmed is
  removed and shown as removed. If most of a draft fails, the Tutor rewrites it once.
- **Contradictions.** When your notes, the lecture and the textbook disagree, you choose which to follow, or have it
  checked on the web. The choice applies to the plan, the lesson and the exported notes.
- **Live plan.** The plan panel shows every task with its agent, dependencies and status. A change of goal produces a
  revised plan: finished tasks and their evidence stay, and you see what was kept, added and removed.
- **Web results need approval.** The Web Validator can only use the results you tick. Only the search query leaves the
  app.
- **Failures.** If one MCP tool fails, the Web Validator tries the other. Any other failure goes to the Planner, which
  retries, goes on without it, plans around it, or asks you. After three failed tasks it always asks.
- **Trace.** The trace panel lists each decision, tool call with arguments, shortened result, approval and plan change,
  with the model and the tokens it used.

### The MCP server

[mcp/web-search-server.mjs](mcp/web-search-server.mjs) is a small MCP server that comes with the app. It needs no API
key and nothing to install. The app starts it by itself as a child process and talks to it with the official
[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
([mcp.ts](src/lib/agents/mcp.ts)). The agent asks the server which tools it has, so another MCP search server can take
its place through `MCP_WEB_SERVER`, and other MCP clients can use this one. The server doesn't get the app's API keys.

## Setup

You need Node.js 20.9 or newer, a free [Groq](https://console.groq.com/keys) API key and a free
[Qdrant Cloud](https://cloud.qdrant.io) cluster. A [Gemini](https://aistudio.google.com/apikey) key is optional; it is
the backup when Groq's daily quota runs out.

```bash
git clone https://github.com/coolprash06/Ahead.git
cd Ahead
npm install
cp .env.example .env.local   # then fill in your keys
```

The course material is not in this repository. Put your own files under `data/` (folders are described in
[material.ts](src/lib/rag/material.ts)) and index them once:

```bash
npm run ingest
```

## Run

```bash
npm run dev        # http://localhost:3000, agents at http://localhost:3000/agent
```

For a production build: `npm run build`, then `npm start`.

With `DEMO_MODE=1` in `.env.local`, the agents only use the files of the demo topic, *fine-tuning and quantization*
(Lecture 3, my notes on it and the textbook chapter), plus Lecture 2, the only lecture that mentions MCP. The files are
listed in [scope.ts](src/lib/agents/scope.ts). To save AI quota, the agents also read shorter excerpts, the Matcher
doesn't search on its own, and the web is only checked when you ask. Every session is recorded in `eval/out/demo/` (not
committed), so that the evals can use it.

With your own files, change that list or leave `DEMO_MODE` empty.

### Reproduce the demo

Set `DEMO_MODE=1`, open `/agent`, and watch the plan and trace panels on the right:

1. Open "Add my own notes to check" and paste: `Half precision (FP16) stores every number in 4 bytes.` (a deliberate test)
2. Send `teach me this`. The Planner asks for a topic first.
3. Answer `Number formats FP32 and FP16: a short overview in one section, then export my notes as a PDF.`
4. Follow the textbook on the conflict card, then approve plan v1. The Tutor writes, the Verifier checks.
5. Send `My friend says MCP hosts are the same thing as MCP servers. Is that right?` The claim goes from the Verifier to
   the Web Validator. Choose Edit on the web results and keep two of them.
6. Send `Change of plan: I don't need the PDF any more. Export my notes as Markdown instead.` Approve plan v2.
7. Edit the title on the export card and apply the changes.

The models are not deterministic, so wording and web results can differ. The recorded session is in
[eval/traces/demo.md](eval/traces/demo.md).

### More things to try

1. "Teach me this": it asks what you mean.
2. "Teach me fine-tuning and quantization", and after the first section: "Skip the rest. Show me how much memory it
   takes to finetune a 7B model."
3. Test whether it corrects a common misconception: open "Add my own notes to check", paste "Half precision (FP16)
   stores every number in 4 bytes", and ask to have your notes on number formats checked.
4. "My friend says MCP hosts are the same thing as MCP servers. Is that right?"

## Deployment

Run Agent Lessons locally, as above. [ahead-pied.vercel.app](https://ahead-pied.vercel.app/) hosts the app, but the agent
mode has not been tested there: it keeps sessions in the server's memory and starts the MCP server as a child process.

## Tests and evals

```bash
npm run test:agents                     # no AI quota: plain-code checks, then the whole graph with a scripted model
npm run eval:agents                     # real models, index and MCP server: the scenarios that haven't passed yet
npm run eval:agents -- lesson claim     # only these, also if they have passed
npm run eval:agents -- --demo           # no AI quota: checks the last session recorded in the app with DEMO_MODE=1
```

| Id | Scenario | Expected |
|---|---|---|
| `lesson` | Normal lesson | gaps, topic map, approved plan, verified sections, export |
| `claim` | "MCP hosts are the same as MCP servers" | refuted with web results the student approved |
| `tutor-error` | Fault injection: two false sentences in the Tutor's draft | the Verifier keeps them out |
| `search-failure` | One MCP tool fails | the agent switches to the other |
| `mcp-down` | The MCP server can't be reached | the claim stays "not confirmed" |
| `export-failure` | PDF export fails | recovers with a Markdown export |
| demo: `vague` | "teach me this" | a clarifying question first |
| demo: `conflict` | Fault injection: a common misconception in pasted notes | flagged; the student's choice decides the lesson |
| demo: `change` | Another export format after the section | revised plan that keeps finished work |
| demo: `web-approval` | A wrong claim in the middle of the lesson | refuted with the web results the student approved |

The four demo scenarios are checked on one recorded session in the app, so they need no runs of their own. The three
failure scenarios start right before the tool that fails, and end as soon as the agents have recovered.

Results and limitations are in [eval/results.md](eval/results.md), and the problems met on the way in
[eval/challenges.md](eval/challenges.md). Each run saves its full trace to `eval/traces/`, as JSON and as readable
Markdown.

To reproduce the faults by hand, set these in `.env.local` and restart the server:

| Variable | Effect |
|---|---|
| `FORCE_TOOL_FAILURE=export_notes:pdf` | PDF export fails, Markdown still works |
| `FORCE_TOOL_FAILURE=web_search` | One MCP tool fails. `mcp` = the whole server. Any tool name works; separate several with commas |
| `INJECT_TUTOR_CLAIM="MCP hosts are the same as MCP servers."` | Adds this sentence to the Tutor's next drafts, marked as a test in the trace |

## Privacy and limits

- Your twin stays in your browser. Each request sends only the parts the tutor needs, and the agents never change it.
- Agent sessions and exported files live in the server's memory (with `DEMO_MODE=1`, sessions are also recorded on disk). They are lost when it restarts, and they don't work
  across several server instances.
- The two analysts save their reports per topic in `data/cache/agents/` (not committed) and reuse them while the
  material and the notes are unchanged. `AGENT_CACHE=0` turns this off. Evals use it too.
- Groq's free tier allows about 8,000 tokens a minute and 200,000 a day per model. The agents spread their calls over
  two models and wait out the per-minute limit visibly. When the daily quota is gone, they need a backup or stop.

## Where things are

| Path | What |
|---|---|
| `src/lib/agents/` | One file per agent, plus `graph.ts` (graph, tool execution, approvals), `state.ts`, `plan.ts`, `tools.ts`, `mcp.ts` (MCP client), `draft.ts` (sentences), `calculate.ts`, `notes.ts` (export), `scope.ts` (demo mode and reading limits), `cache.ts` (saved reports), `session.ts`, `record.ts` (recorded demo sessions) |
| `mcp/` | The MCP web-search server |
| `src/app/api/agent/` | The API: one streamed turn, and export downloads |
| `src/components/agent/` | The Agent Lessons screen: conversation, decision cards, plan and trace panels |
| `src/lib/rag/` | Ingest, Qdrant search, ranking |
| `src/lib/twin.ts` | The AI Twin |
| `eval/` | Tests, scenarios, traces, results, challenges |

## Acknowledgements

- **Models:** OpenAI gpt-oss-120b and gpt-oss-20b on Groq; Google Gemini Flash as backup. Embeddings:
  sentence-transformers all-MiniLM-L6-v2 and BM25, both run by Qdrant Cloud Inference.
- **Libraries:** Next.js, React, LangGraph.js, the MCP TypeScript SDK, zod, groq-sdk, pdf-lib, unpdf, Tailwind CSS,
  three.js with React Three Fiber.
- **Services:** Qdrant Cloud, DuckDuckGo, Wikipedia.
- **Course material** (not included here): lecture transcripts and slides of BITS F471, my own notes, the papers the
  course uses, and the textbook *AI Engineering* by Chip Huyen.
- The notes were put together with explanations from ChatGPT, which is why the agents check them.
- Parts of the code were written with Claude Code.
