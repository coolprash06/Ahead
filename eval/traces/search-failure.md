# Tool failure: one MCP tool is down: PASS

Request: "My friend says MCP hosts are the same thing as MCP servers. Is that right?"

Starts in the middle of a session, right before the tested step: what comes before it is prepared, not run.

Expected: the Web Validator switches to the other search tool by itself. Ran 2026-12-11T00:11:09.909Z in 2 s on openai/gpt-oss-20b, with FORCE_TOOL_FAILURE=web_search.

- [x] web_search failed and the error is in the trace
- [x] The agent switched to another tool
- [x] Its results wait for the student's approval
- [x] The session is still usable

## Student replies

1. web → (end of the scenario)

## Trace

| # | Who | Step | What |
|---|---|---|---|
| 1 | planner | decision | Next: t2 "Check on the web: MCP hosts are the same thing as MCP servers." → web_validator (t1 settled) |
| 2 | web_validator | decision | MCP server connected: it offers web_search, wikipedia_search |
| 3 | web_validator | decision | Chose web_search |
| 4 | web_validator | tool_call `web_search` | Calls web_search on the MCP server<br>`{"query":"MCP hosts same as MCP servers","topn":5}` |
| 5 | tool | tool_error `web_search` | web_search failed (simulated with FORCE_TOOL_FAILURE). |
| 6 | web_validator | decision | web_search failed: tries wikipedia_search instead |
| 7 | web_validator | tool_call `wikipedia_search` | Calls wikipedia_search on the MCP server<br>`{"query":"MCP host server difference","topn":5}` |
| 8 | tool | tool_result `wikipedia_search` | 5 results: Comparison of webmail providers (Wikipedia) (en.wikipedia.org); Minecraft modding (Wikipedia) (en.wikipedia.org); MariaDB (Wikipedia) (en.wikipedia.org); Burroughs Large Systems (Wikipedia) (en.wikipedia.org); Artificial intelligence in music (Wikipedia) (en.wikipedia.org) |

## Final plan

- t1 **done** check: Check: MCP hosts are the same thing as MCP servers.. Not settled by the course material
- t2 **running** web_check: Check on the web: MCP hosts are the same thing as MCP servers. (after t1)
