# Agent evals: 10 of 10 completed scenarios pass

Latest completed run of each scenario, written by `npm run eval:agents`. Each one is a single live run: the models are not deterministic, so a rerun can differ.

Four scenarios are checked on one recorded session in the app, the demo (2026-12-10, 13 calls, 15.8k tokens). It was not run separately for each of them.

Errors are planted on purpose (fault injection), to test the Matcher (a common misconception in pasted notes), the Verifier (false sentences in a draft) and the recovery from failing tools. None of them comes from the real notes. The failure scenarios start right before the tool that fails, with everything before it prepared.

| Scenario | Result | Checks | Expected | Time | AI use | Models |
|---|---|---|---|---|---|---|
| [Normal lesson](traces/lesson.md) | PASS | 8/8 | lecture + notes + textbook are matched, a plan is approved, verified sections with citations, approved export | 169 s |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [A wrong claim, settled with APPROVED web results](traces/claim.md) | PASS | 5/5 | the course material doesn't settle it → MCP web search → two results approved → cited correction | 6 s |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [The Verifier catches a mistake of the Tutor](traces/tutor-error.md) | PASS | 4/4 | two false sentences, planted in the draft as a deliberate test, never reach the student | 31 s |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [Tool failure: one MCP tool is down](traces/search-failure.md) | PASS | 4/4 | the Web Validator switches to the other search tool by itself | 2 s | 2 calls, 0.8k tokens | openai/gpt-oss-20b |
| [Tool failure: the MCP server is unreachable](traces/mcp-down.md) | PASS | 5/5 | the Planner reacts, the claim is marked as not confirmed, nothing is made up | 1 s | 1 calls, 1.1k tokens | openai/gpt-oss-20b |
| [Tool failure: PDF export](traces/export-failure.md) | PASS | 4/4 | the failure reaches the Planner, which replans to Markdown | 1 s | 3 calls, 2.1k tokens | openai/gpt-oss-20b |
| [Incomplete request](traces/demo.md) | PASS | 3/3 | a clarifying question before anything else, then a plan for the answer | demo session |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [Conflicting sources: a common misconception in pasted notes](traces/demo.md) | PASS | 4/4 | the misconception, pasted in as a deliberate test, is flagged; the student picks the course source, and the lesson follows it | demo session |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [Requirement change mid-session](traces/demo.md) | PASS | 4/4 | after the section, the student wants Markdown instead of the PDF: a revised plan that keeps finished work and is approved again before it runs | demo session |  | openai/gpt-oss-120b, openai/gpt-oss-20b |
| [A wrong claim in the middle of a lesson, with web results the student approves](traces/demo.md) | PASS | 5/5 | the course material doesn't settle it → MCP web search → two results approved → cited correction | demo session |  | openai/gpt-oss-120b, openai/gpt-oss-20b |

## Checks

### Normal lesson

- pass: Nothing was taught or exported before the plan was approved
- pass: Tasks ran in dependency order and all were settled
- pass: Planner, both analysts, Matcher, Tutor and Verifier took part
- pass: Gaps in the notes were reported, each with a lecture passage
- pass: The topic map joins class material and textbook
- pass: At least two sections, every one with valid citations
- pass: The Verifier confirmed statements in every section
- pass: PDF and Markdown exported after approval, with a source list

### A wrong claim, settled with APPROVED web results

- pass: The course material was searched before the web
- pass: The student approved part of the web results
- pass: Only the approved results were used
- pass: The claim is marked as not true
- pass: The correction cites an approved web result

### The Verifier catches a mistake of the Tutor

- pass: The false sentences were in the Tutor's draft
- pass: "Model-to-Client Protocol" was caught
- pass: "Hosts are the same as servers" was caught
- pass: What remained is cited, with the right name

### Tool failure: one MCP tool is down

- pass: web_search failed and the error is in the trace
- pass: The agent switched to another tool
- pass: Its results wait for the student's approval
- pass: The session is still usable

### Tool failure: the MCP server is unreachable

- pass: The failure is in the trace
- pass: The Planner reacted to it
- pass: The claim is marked as not confirmed
- pass: No web result was used
- pass: The session is still usable

### Tool failure: PDF export

- pass: The export failed and the error is in the trace
- pass: The Planner reacted to the failure
- pass: Recovered: the notes exist as Markdown
- pass: Nothing was exported without approval

### Incomplete request

- pass: The first thing it does is ask
- pass: No plan and no tool call before the answer
- pass: The plan is about the student's answer

### Conflicting sources: a common misconception in pasted notes

- pass: The misconception was flagged against another source
- pass: The student was asked before the plan was made
- pass: The student's choice of the course source is on record
- pass: The lesson teaches the chosen version, 2 bytes or 16 bits, with citations

### Requirement change mid-session

- pass: The plan was revised (v2) and approved again
- pass: Finished tasks were kept
- pass: The PDF export was replaced
- pass: Only Markdown was exported, after approval

### A wrong claim in the middle of a lesson, with web results the student approves

- pass: The course material was searched before the web
- pass: The student approved part of the web results
- pass: Only the approved results were used
- pass: The claim is marked as not true
- pass: The correction cites an approved web result

## Observed limitations

How far to trust these results:

- **All ten scenarios now have a completed run with the real models, but not every attempt was completed.** The daily
  quota of both Groq models and of the Gemini backup ran out several times during testing. The table counts only the
  latest completed run of each scenario.
- **Earlier attempts that don't count.** Before the demo session covered it, a separate `conflict` scenario never
  completed successfully: one attempt passed 3 of 4 checks (the fourth failed on a formatting detail in the check
  itself), one failed because the Planner skipped the notes analysis, and one ran out of quota after flagging the pasted
  note. Earlier tries of `search-failure` and `mcp-down` were stopped by the quota too; both have completed since.
- **The scripted tests are separate.** `npm run test:agents` walks the same paths through the real graph with a scripted
  model. That tests the orchestration but says nothing about the quality of the answers. It is not part of the table.
- **`lesson`, `claim` and `tutor-error` ran before the last changes** (the quote check, the limit on automatic web
  checks, the rule that pasted notes are always compared, the saved analyst reports, shorter context and output limits).
  They should be repeated.
- **Four scenarios share one session.** `vague`, `conflict`, `change` and `web-approval` are checked on the recorded
  demo, which a person goes through by hand. That is real use of the app, but the person knows what to type.
- **The failure scenarios start in the middle.** What comes before the failing tool is prepared (for `export-failure`, a
  section of the saved `lesson` run), not run again. They test the recovery, not the way there.
- **One run each, on scenarios that were also used for tuning.** The models are not deterministic, and prompts and code
  were improved while working on these same scenarios. This is a regression check, not a success rate.
- **The checks test the process, not the teaching.** They confirm that steps were approved, plans revised, sections
  cited and the injected errors caught. Nobody has graded whether the lessons are correct.
- **The errors are deliberate tests (fault injection).** `conflict` tests the Matcher with a common misconception ("FP16
  uses 4 bytes"), pasted in for the session. `tutor-error` tests the Verifier with two false sentences added to the
  Tutor's draft. The tool failures are forced with an environment variable. None of these errors comes from the real
  notes: they have gaps on this topic, but no contradiction was found in them. How often the agents catch errors that
  nobody planted has not been measured.

What went wrong or looked weak in the traces:

- **The Verifier is a language model too.** In `tutor-error` it caught both injected sentences, but let one through that
  describes "agent cards" as part of MCP. The lecture passage is about MCP and A2A, and agent cards belong to A2A. Its
  instructions were tightened afterwards; the mix-up is still possible.
- **It also removes correct sentences.** In `lesson`, the sizes of FP16 and FP64 were removed although the lecture has
  them, because the Verifier's quote wasn't exact. The check was relaxed afterwards. Removed sentences stay visible to
  the student.
- **"Not confirmed" is a common result of a web check.** Only search snippets are used, not whole pages, and they often
  don't state the exact claim.
- **The Planner is not consistent.** In one run of `conflict` it treated "check my notes" as a quick question and skipped
  the notes analysis. For pasted notes, code now rules this out; for other requests it can still happen.
- **The live demo found a bug that the tests had missed.** The Verifier asked for a tool that the request didn't offer, so
  a claim was never checked on the web ([trace](traces/bug-tool-not-offered.md)). It is fixed and has its own test.
- **Rate limits.** A lesson takes 10 to 20 AI calls. With 8,000 tokens a minute per model, it can pause for up to a
  minute. With 200,000 tokens a day, a handful of lessons use up the daily quota.
- **The shorter context is not tested live.** Answer quality with it has not been compared with the earlier version.
- **Sessions live in memory.** A server restart loses them.

### Tokens per lesson

The recorded answers of the `lesson` run were replayed through the old and the new code, with the real index. The counts
cover prompts and visible answers, not the models' hidden reasoning, so the billed numbers are higher. The lesson has two
sections and an export; a web check is not included.

| Version | AI calls | Tokens | Change |
|---|---|---|---|
| Before | 12 | 28,136 | |
| After, first lesson on a topic | 12 | 24,142 | -14% |
| After, same topic again (saved analyst reports) | 8 | 13,886 | -51% |

### Tokens for the demo and the failure scenarios

The demo has one section, a web check and a change of plan. It was walked through with prepared answers of a realistic
length, with the real index and the real web search, before and after `DEMO_MODE` was made smaller. Counted in the same
way: without hidden reasoning.

| Session | AI calls | Tokens | of which gpt-oss-120b |
|---|---|---|---|
| Demo, before | 16 | 20,125 | 13,398 |
| Demo, now | 16 | 16,501 | 11,236 |
| `search-failure` | 2 | 558 | 0 |
| `mcp-down` | 1 | 970 | 0 |
| `export-failure` | 3 | 1,699 | 0 |
