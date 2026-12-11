# Found in the live demo: a tool call that the request did not offer

Steps 23 to 36 of a session in the app on 2026-12-10 (UTC), before the fix. The student asked whether MCP hosts are the
same thing as MCP servers, and then, after the first failure: "Please check that on the web."

What it shows: the Verifier fails twice in the same way (28 and 35), and the claim never reaches the Web Validator.
The Planner recovers both times (29 and 36): it marks the claim as not confirmed and the lesson can go on.
Cause and fix: see [challenges.md](../challenges.md), "Found in the live demo".

| # | Who | Step | What |
|---|---|---|---|
| 23 | planner | decision | check_claim: You asked whether MCP hosts and MCP servers are the same, which is a factual claim to verify. |
| 24 | planner | decision | Next: t6 "Check: MCP hosts are the same thing as MCP servers." → verifier |
| 25 | verifier | decision | Looks in the course material first |
| 26 | verifier | tool_call `knowledge_base_search` | Calls knowledge_base_search |
| 27 | tool | tool_result `knowledge_base_search` | 3 passages: [11] Lecture 2: LLM Agents and Tool Use; [12] Lecture 2: LLM Agents and Tool Use; [13] Lecture 2: LLM Agents and Tool Use |
| 28 | verifier | tool_error | 400 {"error":{"message":"Tool call validation failed: tool call validation failed: attempted to call tool 'knowledge_base_search' which was not in request.tools","type":"invalid_request_error","code":"tool_use_failed","failed_generation":"{\"name\": \"knowledge_base_search\", \"arguments\": {\"queri |
| 29 | planner | decision | After the failure of t6: continue. The check task failed due to a tool error; we can proceed without confirming the MCP claim and still meet the student’s goal of exporting notes. |
| 30 | planner | decision | check_claim: You asked to verify a claim on the web. |
| 31 | planner | decision | Next: t7 "Check: MCP hosts are the same thing as MCP servers." → verifier |
| 32 | verifier | decision | Looks in the course material first |
| 33 | verifier | tool_call `knowledge_base_search` | Calls knowledge_base_search |
| 34 | tool | tool_result `knowledge_base_search` | 3 passages: [11] Lecture 2: LLM Agents and Tool Use; [12] Lecture 2: LLM Agents and Tool Use; [13] Lecture 2: LLM Agents and Tool Use |
| 35 | verifier | tool_error | 400 {"error":{"message":"Tool call validation failed: tool call validation failed: attempted to call tool 'knowledge_base_search' which was not in request.tools","type":"invalid_request_error","code":"tool_use_failed","failed_generation":"{\"name\": \"knowledge_base_search\", \"arguments\": {\"queri |
| 36 | planner | decision | After the failure of t7: continue. The claim check failed due to a tool error; we can proceed without verifying the claim and keep it marked as not confirmed. |
