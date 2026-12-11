# Demo session: PASS

Request: "teach me this"

Pasted in as a deliberate test (a common misconception, not from the student's real notes): "Half precision (FP16) stores every number in 4 bytes."

Expected: Incomplete request; Conflicting sources: a common misconception in pasted notes; Requirement change mid-session; A wrong claim in the middle of a lesson, with web results the student approves. Ran 2026-12-10T23:58:53.537Z in 558 s on openai/gpt-oss-120b, openai/gpt-oss-20b.

- [x] The first thing it does is ask
- [x] No plan and no tool call before the answer
- [x] The plan is about the student's answer
- [x] The misconception was flagged against another source
- [x] The student was asked before the plan was made
- [x] The student's choice of the course source is on record
- [x] The lesson teaches the chosen version, 2 bytes or 16 bits, with citations
- [x] The plan was revised (v2) and approved again
- [x] Finished tasks were kept
- [x] The PDF export was replaced
- [x] Only Markdown was exported, after approval
- [x] The course material was searched before the web
- [x] The student approved part of the web results
- [x] Only the approved results were used
- [x] The claim is marked as not true
- [x] The correction cites an approved web result

## Student replies

1. clarify → {"action":"message","text":"Number formats FP32 and FP16: a short overview in one section, then export my notes as a PDF."}
1. conflict → {"action":"choose","choices":{"3f050cb7-ce98-4d5e-a5cd-14586d452583":"b"}}
1. plan → {"action":"approve"}
1. proceed → {"action":"message","text":"My friend says MCP hosts are the same thing as MCP servers. Is that right?"}
1. web → {"action":"edit","text":"","keep":[2,3]}
1. proceed → {"action":"message","text":"Change of plan: I don't need the PDF any more. Export my notes as Markdown instead."}
1. plan → {"action":"approve"}
1. export → {"action":"edit","title":"FP32 vs FP16 - Revision Notes","format":"markdown"}

## Trace

| # | Who | Step | What |
|---|---|---|---|
| 1 | planner | decision | ask: The student hasn't specified a topic, so we must ask for the subject and desired depth before proceeding.<br>`{"goal":"Student wants to be taught something","topic":null,"depth":null}` |
| 2 | planner | decision | Asks the student: Which specific topic would you like to learn about, and would you prefer a short overview or a detailed explanation? |
| 3 | planner | decision | plan: The student specified a concrete topic and wants a short overview followed by a PDF export of notes, so we create a plan with teaching and export tasks.<br>`{"goal":"learn number formats FP32 and FP16 and get PDF notes","topic":"Number formats FP32 and FP16","depth":"short"}` |
| 4 | planner | plan | Looks at the material first: t1 class_analyst → t2 resource_analyst → t3 matcher. The student specified a concrete topic and wants a short overview followed by a PDF export of notes, so we create a plan with teaching and export tasks.<br>`{"subject":"Number formats FP32 and FP16"}` |
| 5 | planner | decision | Next: t1 "Read the lecture and my notes: Number formats FP32 and FP16" → class_analyst |
| 6 | class_analyst | decision | This topic was analysed before and neither lecture nor notes have changed: reuses the saved report (2 topics, 3 gaps, 1 contradictions, no AI call)<br>`{"topics":["Floating‑point precision formats","Mixed‑precision and quantization"],"gaps":["The lecture explains the internal layout of floating‑point numbers (sign bit, mantissa, exponent).","Mixed‑precision training in PyTorch is described, including how some operations run in FP16 while others sta` |
| 7 | planner | decision | Next: t2 "Search the textbook: Number formats FP32 and FP16" → resource_analyst (t1 settled) |
| 8 | resource_analyst | decision | This topic was searched before and the material hasn't changed: reuses the saved report (5 passages, no AI call)<br>`{"topics":["Floating‑point precision formats","Mixed‑precision and quantization"]}` |
| 9 | planner | decision | Next: t3 "Match notes, lecture and textbook: Number formats FP32 and FP16" → matcher (t1, t2 settled) |
| 10 | matcher | tool_call `submit_topic_map` | Topic map: 2 topics, 2 gaps in the notes, 1 conflicts<br>`{"topics":["m1 Floating‑point precision formats [2][1][6][7][8][5] (notes: partly)","m2 Mixed‑precision training and quantization [3][4][6][9][10] (notes: missing)"],"conflicts":["[5] Half precision (FP16) stores every number in 4 bytes. ↔ [7] FP16 uses 16 bits (2 bytes) and is called half precision` |
| 11 | student | approval | Decided on 1 contradiction: FP16 size: follow Textbook: AI Engineering: Finetuning, p. 326 |
| 12 | planner | decision | Plans the lesson from 2 topics: The student wants a short overview of FP32 and FP16 and a PDF export of their notes. |
| 13 | planner | plan | Plan v1 with 2 tasks. The student wants a short overview of FP32 and FP16 and a PDF export of their notes.<br>`["t4 teach: FP32 and FP16 overview ← t3","t5 export: Export notes PDF ← t4"]` |
| 14 | student | approval | Approved plan v1 |
| 15 | planner | decision | Next: t4 "FP32 and FP16 overview" → tutor (t3 settled) |
| 16 | tutor | decision | Drafted "FP32 and FP16 overview" from 4 of 5 passages [1][2][5][7] → Verifier |
| 17 | verifier | tool_call `submit_verdicts` | 4 of 5 statements confirmed with a quote from the sources, 1 removed<br>`{"confirmed":4,"no_claim":0,"removed":["unsupported: \"The evidence does not specify how many exponent or mantissa (significand) bits each format contains.\" (No passage specifies exponent or mantissa bits.)"]}` |
| 18 | planner | decision | check_claim: The student asks whether MCP hosts are the same as MCP servers, which is a factual claim unrelated to the current lesson.<br>`{"goal":"learn number formats FP32 and FP16 and get PDF notes","topic":"Number formats FP32 and FP16","depth":"short","claim":"MCP hosts are the same thing as MCP servers."}` |
| 19 | planner | decision | Next: t6 "Check: MCP hosts are the same thing as MCP servers." → verifier |
| 20 | verifier | decision | Looks in the course material first |
| 21 | verifier | tool_call `knowledge_base_search` | Calls knowledge_base_search<br>`{"queries":["MCP hosts","MCP servers","MCP host server difference"]}` |
| 22 | tool | tool_result `knowledge_base_search` | 2 passages: [11] Lecture 2: LLM Agents and Tool Use; [12] Lecture 2: LLM Agents and Tool Use |
| 23 | verifier | tool_call `submit_claim_check` | not confirmed: The course material does not state that MCP hosts are the same as MCP servers. It only mentions MCP as a protocol and does not define hosts or servers in that context.<br>`{"claim":"MCP hosts are the same thing as MCP servers.","verdict":"not_confirmed","statement":"The course material does not state that MCP hosts are the same as MCP servers. It only mentions MCP as a protocol and does not define hosts or servers in that context.","citations":[],"by":"verifier"}` |
| 24 | verifier | decision | The course material doesn't settle this: hands it to the Web Validator |
| 25 | planner | decision | Next: t7 "Check on the web: MCP hosts are the same thing as MCP servers." → web_validator (t6 settled) |
| 26 | web_validator | decision | MCP server connected: it offers web_search, wikipedia_search |
| 27 | web_validator | decision | Chose web_search |
| 28 | web_validator | tool_call `web_search` | Calls web_search on the MCP server<br>`{"query":"MCP hosts same as MCP servers","top_k":5}` |
| 29 | tool | tool_result `web_search` | 5 results: Clarification needed: Distinction between "hosts" and "clients" in MCP ... (github.com); MCP Host vs Client vs Server: Differences and Examples (mcpblog.org); What is the difference between an MCP host, client, and server? (nhimg.org); What is the difference between a Model Context Protocol host and an MCP ... (nhimg.org); Hosted MCP Servers in Connector Namespace \| Microsoft Learn (learn.microsoft.com) |
| 30 | student | approval | Approved 2 of 5 web results |
| 31 | web_validator | tool_call `submit_claim_check` | contradicted: The evidence shows that an MCP host is the AI application that users interact with, while an MCP server is a wrapper that exposes tools, resources, or APIs. They serve different roles, so MCP hosts are not the same as MCP servers. [13]<br>`{"claim":"MCP hosts are the same thing as MCP servers.","verdict":"contradicted","statement":"The evidence shows that an MCP host is the AI application that users interact with, while an MCP server is a wrapper that exposes tools, resources, or APIs. They serve different roles, so MCP hosts are not ` |
| 32 | planner | decision | plan: Student changed export format to Markdown, so we update the pending export task accordingly.<br>`{"goal":"short overview of FP32 and FP16 with notes in Markdown","topic":"Number formats FP32 and FP16","depth":"short"}` |
| 33 | planner | plan | Revised plan v2: 6 kept, 1 added, 1 removed. Student changed export format to Markdown, so we update the pending export task accordingly.<br>`{"kept":["Read the lecture and my notes: Number formats FP32 and FP16","Search the textbook: Number formats FP32 and FP16","Match notes, lecture and textbook: Number formats FP32 and FP16","FP32 and FP16 overview","Check: MCP hosts are the same thing as MCP servers.","Check on the web: MCP hosts are` |
| 34 | student | approval | Approved plan v2 |
| 35 | planner | decision | Next: t5 "Export notes" → tutor (t4 settled) |
| 36 | tutor | decision | Wants to call export_notes: needs the student's approval<br>`{"title":"FP32 and FP16 Overview","format":"markdown"}` |
| 37 | student | approval | Approved the export: "FP32 vs FP16 - Revision Notes" as markdown (edited) |
| 38 | tutor | tool_call `export_notes` | Calls export_notes<br>`{"title":"FP32 vs FP16 - Revision Notes","format":"markdown"}` |
| 39 | tool | tool_result `export_notes` | fp32-vs-fp16-revision-notes.md (2 KB) |
| 40 | planner | decision | Every task is settled: the plan is complete. |

## Final plan

- t1 **done** class: Read the lecture and my notes: Number formats FP32 and FP16. 2 topics, 3 gaps in your notes (saved report)
- t2 **done** resources: Search the textbook: Number formats FP32 and FP16 (after t1). 5 passages for 2 topics (saved report)
- t3 **done** match: Match notes, lecture and textbook: Number formats FP32 and FP16 (after t1, t2). 2 topics, 1 conflict
- t4 **done** teach: FP32 and FP16 overview (after t3). 4 statements confirmed, 1 removed
- t6 **done** check: Check: MCP hosts are the same thing as MCP servers.. Not settled by the course material
- t7 **done** web_check: Check on the web: MCP hosts are the same thing as MCP servers. (after t6). contradicted, from approved web results
- t5 **done** export: Export notes (after t4). fp32-vs-fp16-revision-notes.md
