# Challenges

Problems met while building the agent mode, with their cause and what was done. Open ones are marked.

## Models and rate limits

| Problem | Cause | Fix |
|---|---|---|
| Tool calls failed again and again, and it looked like "high demand" | Groq rejects a tool call when a required field is missing (400 `tool_use_failed`), and the models leave out fields that may be null. Silent retries then used up the per-minute limit | Optional fields have a default and are optional in the tool's schema (`argsSchema()` in `llm.ts`) |
| Sessions stopped when a model's daily quota ran out | Groq's free tier has 200,000 tokens a day per model | Gemini as a backup. It needs the same tool calls, so every call is a single turn that works on both |
| The Gemini backup failed too | Its free tier also has a small daily quota, and it was sometimes overloaded | The agents on the small model can fall back to the big one, which has its own quota. **Open:** if both are empty, the agents stop with a clear message |
| An eval hung for minutes | It waited and retried although the *daily* quota was gone | Daily-quota errors end a scenario at once; per-minute limits are waited out at most twice per turn |
| A third Groq model as a spare didn't work | `qwen3.8-27b` is limited to 1,000 output tokens a minute, less than one agent call needs | Not used. "Request too large" errors now go to the next model instead of being retried |
| Reading a whole lecture plus notes didn't fit into one call | 8,000 tokens a minute, prompt and answer together | The Class Analyst gets the closest passages, up to about 2,400 words, in reading order |
| A lesson used about 28,000 tokens, so a few lessons emptied the daily quota | Both analysts read the same material again for every session on a topic, and passages were longer than needed | Their reports are saved per topic in `data/cache/agents/` and reused until the material or the notes change. Shorter passages and an output limit per call. About 24,000 tokens for a new topic, 14,000 for a known one (estimates without reasoning) |
| No cheaper model for the small steps | `llama-3.1-8b-instant` and `llama-3.3-70b` are no longer offered to this account. `gpt-oss-safeguard-20b` can call tools, but is limited to 2,000 tokens a minute | gpt-oss-20b does the small steps, now also the reaction to failures. The Planner only gets the rules that apply at the moment, and `DEMO_MODE` reads less |

## Planning and state

| Problem | Cause | Fix |
|---|---|---|
| New tasks disappeared from a revised plan | The model gave new work the id of a finished task, and it was taken for a repeat | A task only counts as a repeat if id, kind and title all match |
| "Continue" after an error skipped the interrupted step | Writing to the graph's state replaced the pending step | The graph is resumed without writing anything |
| Endless replanning after failures | The model kept planning around the same broken tool | At most two attempts per task, and after three failed tasks the student is asked |
| The student had to approve twice after a failed textbook search | The Planner revised a plan while the material was still being prepared | During preparation a failure is skipped or retried; the plan is made once, at the end |
| A missing textbook chapter counted as a failure | "Nothing relevant" was always an error, even if the lecture covered the subject | With lecture passages at hand, the lesson goes on without the textbook |
| Pasted notes were sometimes not checked | The Planner treated "check my notes" as a quick question and skipped the notes analysis | Code makes sure that pasted notes are always compared |

## Found in the live demo

| Problem | Cause | Fix |
|---|---|---|
| Checking a claim failed twice with a 400 error (`tool_use_failed`), and the claim never reached the web ([trace](traces/bug-tool-not-offered.md)) | To save tokens, `DEMO_MODE` had been cut to one search per check. The Verifier's prompt still mentioned a second one, so the model called `knowledge_base_search` when the request no longer offered it, and Groq refuses the whole answer then. The scripted tests didn't notice, because their stand-in model never asked for a tool it wasn't offered | Each prompt only names what is possible on that turn. Tools that are used up stay in the request; calling one again gets a reminder instead of an error. This applies to every agent that calls tools in a loop |
| After that error, the check stopped at "not confirmed", even when the student asked for the web | A failed check was handled like any failed task: go on without it | A failed check of the Verifier always goes to the Web Validator. If the student asks for the web, or the same claim was left open before, it goes there directly |
| The raw JSON of the error was shown in the chat | Error messages were passed on as they were | The chat gets a short sentence. The full error is in the details of the trace step |

What worked: the Planner reacted to both failures by itself, marked the claim as not confirmed instead of guessing, and
the lesson could go on. `npm run test:agents` now has a stand-in that refuses unknown tools the way Groq does. It failed
with the same error before the fix and passes since. Two live calls confirmed the step that had failed.

## MCP

| Problem | Cause | Fix |
|---|---|---|
| No ready-made server fitted | One npm server needs the Bun runtime. Others rely on scraping packages or need Python on the machine | A small server in the repository (`mcp/`), with DuckDuckGo and Wikipedia as two tools. `MCP_WEB_SERVER` can point to another one |
| DuckDuckGo sometimes refuses automated searches | Bot protection | The tool reports an error, and the agent chooses Wikipedia instead |
| API keys could leak to a child process | Child processes usually inherit all environment variables | The MCP SDK only passes on a short list of harmless ones, and nothing is added to it |

## Wrong content

| Problem | Cause | Fix |
|---|---|---|
| The Tutor expanded MCP as "Model-to-Client Protocol" | gpt-oss-20b filled in an abbreviation from memory | The Verifier treats expansions as claims that need a passage |
| The Tutor wrote that MCP hosts are the same as servers, with a citation | The app only checked that the cited passage existed, not that it said so | The Verifier needs a quote for every sentence, and code looks for it in the passage |
| The Verifier accepted "agent cards" as a part of MCP | The passage was about MCP *and* A2A; agent cards belong to A2A | The Verifier is told to check that the passage speaks about the same thing, and the Tutor to write one fact per sentence. **Open:** this is still the model's judgement, so similar mix-ups can get through |
| Correct sentences were removed | The Verifier paraphrased the passage instead of quoting it | If the quote isn't found, the sentence also counts when the named passage has all its numbers and most of its words |
| Transcription errors changed the meaning ("phone Tanish" for "prompt-based") | Speech recognition of technical terms | The Class Analyst repairs them. Code only accepts repairs of words that are in the transcript. **Open:** a wrong repair is possible |

## Evaluation

| Problem | Cause | Fix |
|---|---|---|
| A check passed without testing anything | "Only approved web results were used" is also true when no web search happened | Checks now require that the event took place. The `claim` scenario has its own trace with approved results |
| **Open: overfitting** | Prompts and code were improved on the same scenarios that are reported, and each was run once | Stated in `results.md`. The results are a regression check, not a success rate |
| Four more live runs were too expensive | Each repeated the same preparation: reading, searching, matching | The demo session is recorded, and the checks of four scenarios run on it without any AI call. The failure scenarios start right before the failing tool: 1 to 3 calls instead of 5 to 12 |
| Testing every path costs too much quota | One lesson takes more than ten AI calls | `npm run test:agents` runs the real graph with a scripted model, without any quota |
| My notes contain no real contradiction on the demo topic | They have gaps, but nothing that was clearly wrong | A deliberate test (fault injection): a common misconception is pasted into the session as a note, to see if the Matcher flags it. The real notes are untouched |
