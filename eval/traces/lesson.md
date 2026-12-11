# Normal lesson: PASS

Request: "Teach me fine-tuning and quantization: a short overview in two sections, then export my notes as pdf and markdown."

Expected: lecture + notes + textbook are matched, a plan is approved, verified sections with citations, approved export. Ran 2026-12-10T22:45:47.211Z in 169 s on openai/gpt-oss-120b, openai/gpt-oss-20b.

- [x] Nothing was taught or exported before the plan was approved
- [x] Tasks ran in dependency order and all were settled
- [x] Planner, both analysts, Matcher, Tutor and Verifier took part
- [x] Gaps in the notes were reported, each with a lecture passage
- [x] The topic map joins class material and textbook
- [x] At least two sections, every one with valid citations
- [x] The Verifier confirmed statements in every section
- [x] PDF and Markdown exported after approval, with a source list

## Student replies

1. plan → {"action":"approve"}
1. web → {"action":"approve"}
1. proceed → {"action":"approve"}
1. proceed → {"action":"approve"}
1. export → {"action":"approve"}

## Trace

| # | Who | Step | What |
|---|---|---|---|
| 1 | planner | decision | plan: The student wants a short overview of fine-tuning and quantization in two sections, then export notes, which fits within the existing topic map, so we create a plan.<br>`{"goal":"short overview of fine-tuning and quantization with export","topic":"fine-tuning and quantization","depth":"short"}` |
| 2 | planner | plan | Looks at the material first: t1 class_analyst → t2 resource_analyst → t3 matcher. The student wants a short overview of fine-tuning and quantization in two sections, then export notes, which fits within the existing topic map, so we create a plan.<br>`{"subject":"fine-tuning and quantization"}` |
| 3 | planner | decision | Next: t1 "Read the lecture and my notes: fine-tuning and quantization" → class_analyst |
| 4 | class_analyst | tool_call `read_class_material` | Calls read_class_material<br>`{"subject":"fine-tuning and quantization"}` |
| 5 | tool | tool_result `read_class_material` | 12 lecture and 5 notes passages from: Lecture 3: Fine-Tuning, Memory and Quantization; Notes: Intro to LLM's PPT 1 |
| 6 | class_analyst | decision | 5 topics; 1 transcription errors repaired; 6 gaps in the notes; 0 contradictions between notes and lecture<br>`{"topics":["Prompt‑based usage vs Fine‑tuning","Memory bottleneck and Quantization","Precision formats and Mixed‑precision","Fine‑tuning process for LLMs","Scaling Laws"],"corrections":["phone Tanish → prompt‑based"],"gaps":["The lecture explains that each training epoch stores initial weights, loss` |
| 7 | planner | decision | Next: t2 "Search the textbook: fine-tuning and quantization" → resource_analyst (t1 settled) |
| 8 | resource_analyst | decision | Plans its search from the lecture's topics |
| 9 | resource_analyst | tool_call `knowledge_base_search` | Calls knowledge_base_search<br>`{"queries":["prompt-based usage vs fine-tuning","memory bottleneck quantization fine-tuning","precision formats mixed-precision FP32 FP16 FP64","fine-tuning process LLMs BERT downstream labeled dataset","scaling laws loss model size dataset compute power-law"]}` |
| 10 | tool | tool_result `knowledge_base_search` | 12 passages: [18] Textbook: AI Engineering: Finetuning, p. 315; [19] Textbook: AI Engineering: Finetuning, p. 316; [20] Textbook: AI Engineering: Finetuning, p. 336; [21] Textbook: AI Engineering: Finetuning, p. 320; [22] Textbook: AI Engineering: Finetuning, p. 361; [23] Textbook: AI Engineering: Finetuning, p. 329; [24] Textbook: AI Engineering: Finetuning, p. 326; [25] Textbook: AI Engineering: Finetuning, p. 326; [26] Textbook: AI Engineering: Finetuning, p. 326; [27] Textbook: AI Engineering: Finetuning, p. 334; [28] Textbook: AI Engineering: Finetuning, p. 85; [29] Textbook: AI Engineering: Finetuning, p. 83 |
| 11 | resource_analyst | decision | Something is still missing: searches again |
| 12 | resource_analyst | tool_call `knowledge_base_search` | Calls knowledge_base_search<br>`{"queries":["scaling laws loss model size dataset compute power law","scaling laws AI models compute vs performance"]}` |
| 13 | tool | tool_result `knowledge_base_search` | 7 passages: [23] Textbook: AI Engineering: Finetuning, p. 329; [30] Textbook: AI Engineering: Finetuning, p. 68; [31] Textbook: AI Engineering: Finetuning, p. 360; [32] Textbook: AI Engineering: Finetuning, p. 355; [33] Textbook: AI Engineering: Finetuning, p. 360; [34] Textbook: AI Engineering: Finetuning, p. 341; [35] Textbook: AI Engineering: Finetuning, p. 324 |
| 14 | resource_analyst | tool_call `report_resources` | 9 of 18 passages are relevant; missing: Scaling Laws: no passages covering loss scaling with model size, dataset size, compute power‑law formulas.<br>`{"topics":["Prompt‑based usage vs Fine‑tuning [18][19]","Memory bottleneck and Quantization [21][23][35]","Precision formats and Mixed‑precision [24][25][26]","Fine‑tuning process for LLMs [29]"],"missing":"Scaling Laws: no passages covering loss scaling with model size, dataset size, compute power‑` |
| 15 | planner | decision | Next: t3 "Match notes, lecture and textbook: fine-tuning and quantization" → matcher (t1, t2 settled) |
| 16 | matcher | tool_call `submit_topic_map` | Topic map: 5 topics, 3 gaps in the notes, 0 conflicts<br>`{"topics":["m1 Prompt‑based usage vs Fine‑tuning [1][2][18][19] (notes: covered)","m2 Memory bottleneck and Quantization [3][4][6][7][21][23] (notes: partly)","m3 Precision formats and Mixed‑precision training [7][8][9][10][24][25] (notes: missing)","m4 Fine‑tuning process for LLMs [15][16][29] (not` |
| 17 | planner | decision | Plans the lesson from 5 topics: The topic map already contains the needed material, so we can create a lesson plan with two teaching sections and an export task. |
| 18 | planner | plan | Plan v1 with 3 tasks. The topic map already contains the needed material, so we can create a lesson plan with two teaching sections and an export task.<br>`["t4 teach: Fine‑tuning overview ← t3","t5 teach: Quantization overview ← t3, t4","t6 export: Export notes ← t5, t4"]` |
| 19 | student | approval | Approved plan v1 |
| 20 | planner | decision | Next: t4 "Fine‑tuning overview" → tutor (t3 settled) |
| 21 | tutor | decision | Drafted "Fine‑tuning overview" from 5 of 7 passages [1][2][15][16][18] → Verifier |
| 22 | verifier | tool_call `submit_verdicts` | 5 of 7 statements confirmed with a quote from the sources, 2 removed<br>`{"confirmed":5,"no_claim":1,"removed":["unsupported: \"Why it helps performance: the extra training adapts the model’s parameters to the target distribution, often yielding higher accuracy than prompt engineering alone.\" (No passage says this.)","unsupported: \"It also lets you replace long example` |
| 23 | verifier | decision | Not in the sources, but it matters: asks the Web Validator to check "extra training adapts parameters and yields higher accuracy than prompt engineering alone" |
| 24 | planner | decision | Next: t7 "Check on the web: extra training adapts parameters and yields higher accuracy than prompt engineering alone" → web_validator (t4 settled) |
| 25 | web_validator | decision | MCP server connected: it offers web_search, wikipedia_search |
| 26 | web_validator | decision | Chose web_search |
| 27 | web_validator | tool_call `web_search` | Calls web_search on the MCP server<br>`{"query":"extra training adapts parameters higher accuracy than prompt engineering alone","topn":5}` |
| 28 | tool | tool_result `web_search` | 5 results: Dynamic Subset Tuning: Expanding the Operational Range of Parameter ... (arxiv.org); Is Fine-Tuning Better Than Prompt Engineering in 2026? (llm-stats.com); From Parameters to Prompts: Understanding and Mitigating the Factuality ... (arxiv.org); PROMPTx-PE: Adaptive Optimization of Prompt Engineering ... - ScienceDirect (www.sciencedirect.com); Fine-Tuning vs Prompt Engineering: LLM Apps Guide (www.cmarix.com) |
| 29 | student | approval | Approved 5 of 5 web results |
| 30 | web_validator | tool_call `submit_claim_check` | not confirmed: No passage settles this.<br>`{"claim":"extra training adapts parameters and yields higher accuracy than prompt engineering alone","verdict":"not_confirmed","statement":"No passage settles this.","citations":[],"by":"web_validator"}` |
| 31 | student | approval | Proceed |
| 32 | planner | decision | Next: t5 "Quantization overview" → tutor (t3, t4 settled) |
| 33 | tutor | decision | Drafted "Quantization overview" from 5 of 8 passages [3][7][8][10][21] → Verifier |
| 34 | verifier | tool_call `submit_verdicts` | 5 of 9 statements confirmed with a quote from the sources, 4 removed<br>`{"confirmed":5,"no_claim":1,"removed":["unsupported: \"Fine-tuning adds extra storage needs for the original weights, loss values, and weight updates, which grows quickly with thousands of neurons.\" (No passage says this: the quote given for it isn't in the sources.)","unsupported: \"64-bit (double` |
| 35 | student | approval | Proceed |
| 36 | planner | decision | Next: t6 "Export notes" → tutor (t5, t4 settled) |
| 37 | tutor | decision | Wants to call export_notes: needs the student's approval<br>`{"title":"Fine-tuning and Quantization Overview","format":"both"}` |
| 38 | student | approval | Approved the export: "Fine-tuning and Quantization Overview" as both |
| 39 | tutor | tool_call `export_notes` | Calls export_notes<br>`{"title":"Fine-tuning and Quantization Overview","format":"both"}` |
| 40 | tool | tool_result `export_notes` | fine-tuning-and-quantization-overview.pdf (21 KB), fine-tuning-and-quantization-overview.md (3 KB) |
| 41 | planner | decision | Every task is settled: the plan is complete. |

## Final plan

- t1 **done** class: Read the lecture and my notes: fine-tuning and quantization. 5 topics, 6 gaps in your notes
- t2 **done** resources: Search the textbook: fine-tuning and quantization (after t1). 9 passages for 4 topics
- t3 **done** match: Match notes, lecture and textbook: fine-tuning and quantization (after t1, t2). 5 topics
- t4 **done** teach: Fine‑tuning overview (after t3). 5 statements confirmed, 2 removed
- t7 **done** web_check: Check on the web: extra training adapts parameters and yields higher accuracy than prompt engineering alone (after t4). not confirmed, from approved web results
- t5 **done** teach: Quantization overview (after t3, t4). 5 statements confirmed, 4 removed
- t6 **done** export: Export notes (after t5, t4). fine-tuning-and-quantization-overview.pdf, fine-tuning-and-quantization-overview.md
